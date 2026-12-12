const bad = (m) => Object.assign(new Error(m), { status: 400 });
// Cálculo rent-to-own: cuota semanal por amortización francesa.
// El pago semanal incluye renta + abono a propiedad; el % de propiedad
// crece con el capital amortizado más el enganche.
export function quote({ price, downPayment, weeks, annualRate }) {
  price = Number(price); downPayment = Number(downPayment);
  weeks = Number(weeks); annualRate = Number(annualRate);
  if (![price, downPayment, weeks, annualRate].every(Number.isFinite)) throw bad('Parámetros inválidos');
  if (price <= 0) throw bad('Precio inválido');
  if (!Number.isInteger(weeks) || weeks < 12 || weeks > 260) throw bad('Plazo debe ser 12–260 semanas');
  if (downPayment < price * 0.1) throw bad('Enganche mínimo 10% del precio');
  if (downPayment >= price) throw bad('Enganche debe ser menor al precio');
  if (annualRate < 0 || annualRate > 1) throw bad('Tasa inválida');

  const principal = price - downPayment;
  const r = annualRate / 52;
  const weekly = r === 0 ? principal / weeks : (principal * r) / (1 - Math.pow(1 + r, -weeks));
  const total = weekly * weeks;
  const round = (n) => Math.round(n * 100) / 100;
  return {
    price, downPayment, weeks, annualRate,
    principal: round(principal),
    weeklyPayment: round(weekly),
    totalPaid: round(total + downPayment),
    totalInterest: round(total - principal),
    ownershipAtStart: round((downPayment / price) * 100),
  };
}

export function schedule(q, every = 1) {
  const r = q.annualRate / 52;
  let bal = q.principal;
  const rows = [];
  for (let w = 1; w <= q.weeks; w++) {
    const interest = bal * r;
    const cap = q.weeklyPayment - interest;
    bal = Math.max(0, bal - cap);
    if (w % every === 0 || w === q.weeks)
      rows.push({ week: w, balance: Math.round(bal * 100) / 100,
        ownership: Math.round(((q.price - bal) / q.price) * 10000) / 100 });
  }
  return rows;
}
