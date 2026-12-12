const bad = (m) => Object.assign(new Error(m), { status: 400 });

// Reglas comerciales:
//  - Renta: `weeks` semanas a `weeklyRent` de canon.
//  - Opción de compra al final: valor comercial − descuento (30 %), financiable a 36 o 48 meses
//    con tasa efectiva anual (E.A.) convertida a tasa efectiva mensual: (1+EA)^(1/12) − 1.
export const monthlyRate = (ea) => Math.pow(1 + ea, 1 / 12) - 1;
export const PURCHASE_TERMS = [36, 48];

export function pmt(principal, r, n) {
  return r === 0 ? principal / n : (principal * r) / (1 - Math.pow(1 + r, -n));
}

export function rentPlan({ weeklyRent, weeks }) {
  if (!(weeklyRent > 0) || !Number.isInteger(weeks) || weeks < 1) throw bad('Plan de renta inválido');
  return { weeklyRent, weeks, totalRent: weeklyRent * weeks };
}

// Cuotas mensuales enteras en pesos; la última ajusta el saldo para cerrar en cero.
export function purchaseSchedule(principal, ea, months) {
  const r = monthlyRate(ea), pay = Math.round(pmt(principal, r, months));
  let bal = principal; const rows = [];
  for (let k = 1; k <= months; k++) {
    const interest = bal * r;
    const amount = k === months ? Math.round(bal + interest) : pay;
    const capital = amount - interest;
    bal = Math.max(0, bal - capital);
    rows.push({ n: k, amount, interest: Math.round(interest), capital: Math.round(capital), balance: Math.round(bal) });
  }
  return rows;
}

export function purchaseOffer({ commercialValue, discountPct, ea, terms = PURCHASE_TERMS }) {
  if (!(commercialValue > 0) || !(discountPct >= 0 && discountPct < 1) || !(ea >= 0 && ea <= 1)) throw bad('Parámetros de compra inválidos');
  const discount = Math.round(commercialValue * discountPct), price = commercialValue - discount;
  return {
    commercialValue, discountPct, discount, price, ea, monthlyRate: monthlyRate(ea),
    options: terms.map((months) => {
      const rows = purchaseSchedule(price, ea, months), total = rows.reduce((s, x) => s + x.amount, 0);
      return { months, monthlyPayment: rows[0].amount, totalPaid: total, totalInterest: total - price };
    }),
  };
}
