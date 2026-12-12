// Retención y supresión de datos personales. Los plazos son configurables y deben confirmarse con asesoría legal.
// Nunca se tocan solicitudes con contrato.
export function eraseApplication(db, removeFile, id, { keepRow }) {
  if (db.prepare('SELECT 1 FROM contracts WHERE application_id=?').get(id)) return false;
  for (const f of db.prepare("SELECT id FROM files WHERE owner_type='application' AND owner_id=?").all(id)) removeFile(f.id);
  db.exec('BEGIN');
  try {
    if (keepRow) db.prepare("UPDATE applications SET full_name='[suprimido]', doc_number=NULL, email=NULL, phone=NULL, data='{}', review_note=NULL, updated_at=updated_at WHERE id=?").run(id);
    else { db.prepare('DELETE FROM checks WHERE application_id=?').run(id); db.prepare('DELETE FROM consents WHERE application_id=?').run(id); db.prepare('DELETE FROM applications WHERE id=?').run(id); }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return true;
}

export function runRetention(db, cfg, removeFile) {
  const out = { drafts: 0, rejected: 0, telemetry: db.prepare("DELETE FROM telemetry WHERE ts < strftime('%Y-%m-%dT%H:%M:%SZ','now','-90 days')").run().changes };
  for (const a of db.prepare(`SELECT id FROM applications WHERE status='borrador' AND updated_at < datetime('now', ?)`).all(`-${cfg.retention.draftDays} days`))
    if (eraseApplication(db, removeFile, a.id, { keepRow: false })) out.drafts++;
  for (const a of db.prepare(`SELECT id FROM applications WHERE status='rechazada' AND full_name<>'[suprimido]' AND updated_at < datetime('now', ?)`).all(`-${cfg.retention.rejectedDays} days`))
    if (eraseApplication(db, removeFile, a.id, { keepRow: true })) out.rejected++;
  return out;
}
