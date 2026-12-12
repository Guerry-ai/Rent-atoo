export function actView(db, id) {
  const h = db.prepare(`SELECT h.*, p.scheduled_at, p.type, p.contract_id, sc.name center, sc.address center_address, sc.city center_city,
      a.full_name, a.doc_number, u.plate, u.vin, v.brand, v.model, u.year FROM handover_acts h
    JOIN appointments p ON p.id=h.appointment_id JOIN service_centers sc ON sc.id=p.center_id JOIN contracts c ON c.id=p.contract_id
    JOIN applications a ON a.id=c.application_id JOIN units u ON u.id=c.unit_id JOIN vehicles v ON v.id=u.vehicle_id WHERE h.id=?`).get(id);
  if (!h) return null;
  const services = JSON.parse(h.services), parts = JSON.parse(h.parts || '[]');
  return { ...h, services, parts, number: `ACTA-${String(h.id).padStart(6, '0')}`,
    total: services.reduce((s, x) => s + x.cost, 0) + parts.filter((x) => x.coverage === 'cliente').reduce((s, x) => s + x.lineCost, 0) };
}

