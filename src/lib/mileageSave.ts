// src/lib/mileageSave.ts
// A mileage trip saved from the crew app's Mileage screen: sent now, or kept
// on the phone and sent when signal comes back (lib/outbox).
//
// Before this (Five Star, 2026-12-13) the screen inserted straight into
// mileage_logs. With no signal at Stop and save the insert failed after the
// GPS odometer had already been cleared, so the trip was lost and "please try
// again" had nothing left to try. A dead zone mid-drive never cost miles (the
// odometer is kept on the phone); the save was the gap.
//
// The trip's id is made here, and the write is an upsert that does nothing on
// a conflict (ON CONFLICT (id) DO NOTHING). So a resend after an answer that
// never arrived (the row landed, the phone saw no signal) can't log the trip
// twice. The database still prices it: stamp_mileage_log_pay (web
// 20261016175210) runs on the proposed row and stamps a crew member's
// reimbursement at miles x the company's rate, and with DO NOTHING no UPDATE
// is attempted, so its "crew change no logged trip" refusal never fires.
// Checked as a lead cleaner against prod 2026-12-13, rolled back: first
// insert 1 row, the resend 0 rows and no error, amount stamped.
import { writeThrough, uuid4, type OutboxWrite } from './outbox'

export type TripSaveResult = 'saved' | 'queued' | 'failed'

export interface TripOwner { id: string; tenant_id: string }

/** The outbox write for one trip. `row` is the trip itself (dates, labels,
 *  miles, amount, purpose, notes); who it belongs to, and that it starts
 *  unflagged, are set here and can't be overridden by it. */
export function mileageTripWrite(user: TripOwner, row: Record<string, any>, id: string = uuid4()): OutboxWrite {
  return {
    table: 'mileage_logs', op: 'upsert', onConflict: 'id', ignoreDuplicates: true,
    values: { ...row, id, tenant_id: user.tenant_id, user_id: user.id, flagged: false },
  }
}

/** 'saved' = on the server; 'queued' = kept on this phone until there's
 *  signal (saved, as far as the crew member is concerned); 'failed' = a real
 *  answer from the server (a refusal), not the signal. */
export async function saveMileageTrip(user: TripOwner, row: Record<string, any>): Promise<TripSaveResult> {
  const { error, queued } = await writeThrough(mileageTripWrite(user, row))
  if (error) return 'failed'
  return queued ? 'queued' : 'saved'
}
