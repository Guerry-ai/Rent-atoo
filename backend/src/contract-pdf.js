import PDFDocument from 'pdfkit';
import { purchaseOffer } from './calc.js';

export const CONTRACT_VERSION = 'contrato-v1-2026-12';
const cop = (n) => '$' + Math.round(n).toLocaleString('es-CO');
const BLANK = '____________________';

// Contrato de arrendamiento con opción de compra. model=true marca "MODELO" (informativo, sin validez);
// el contrato real incluye anclas invisibles para las firmas en DocuSign.
// TEXTO BORRADOR: debe ser revisado por asesoría legal antes de uso comercial.
export function buildContractPdf({ company, vehicle, terms, applicant, unit, number, model }) {
  const offer = purchaseOffer({ commercialValue: terms.price, discountPct: terms.discountPct, ea: terms.ea });
  const total = terms.weeklyRent * terms.weeks;
  const A = applicant || {}, U = unit || {};
  const clauses = [
    ['PRIMERA. OBJETO', `EL ARRENDADOR entrega a EL ARRENDATARIO a título de arrendamiento con opción de compra el vehículo eléctrico ${vehicle.brand} ${vehicle.model}, placa ${U.plate || BLANK}, VIN ${U.vin || BLANK}, año ${U.year || '____'}, para su uso como vehículo de transporte propio o de plataformas de movilidad, en las condiciones de este contrato.`],
    ['SEGUNDA. PLAZO Y CANON', `El plazo es de ${terms.weeks} semanas contadas desde la fecha de entrega del vehículo, con un canon semanal de ${cop(terms.weeklyRent)} (total de canon: ${cop(total)}), pagadero por semana vencida mediante la pasarela de pagos dispuesta por EL ARRENDADOR (PSE, tarjeta u otros medios habilitados). Los pagos se acumulan en el estado de cuenta del contrato y se aplican primero al canon exigible más antiguo.`],
    ['TERCERA. OPCIÓN DE COMPRA', `Al terminar el plazo, con el canon pagado en su totalidad y sin mora, EL ARRENDATARIO podrá ejercer la opción de compra por el valor comercial de ${cop(offer.commercialValue)} con un descuento del ${Math.round(offer.discountPct * 100)}% (${cop(offer.discount)}), es decir, ${cop(offer.price)}. Este valor podrá financiarse a ${offer.options.map((o) => o.months).join(' o ')} meses con una tasa efectiva anual del ${(offer.ea * 100).toFixed(2)}% (≈ ${(offer.monthlyRate * 100).toFixed(4)}% efectiva mensual), con cuotas mensuales de ${offer.options.map((o) => `${cop(o.monthlyPayment)} (${o.months} meses)`).join(' o ')}. No se exige cuota inicial. La transferencia de la propiedad se hará una vez cancelado el valor de la opción de compra o, si se financia, conforme a las garantías que se pacten.`],
    ['CUARTA. OBLIGACIONES DEL ARRENDATARIO', 'Usar el vehículo de forma diligente y solo en territorio colombiano; no subarrendarlo, cederlo ni prestarlo; mantenerlo con SOAT y revisión técnico-mecánica vigentes; llevarlo a los mantenimientos programados en los centros de servicio autorizados según el plan anual; asumir los comparendos, multas, peajes y demás sanciones generados durante el contrato; permitir las inspecciones fotográficas y audiovisuales de entrega y devolución; y reportar de inmediato cualquier siniestro, daño o pérdida.'],
    ['QUINTA. OBLIGACIONES DEL ARRENDADOR', 'Entregar el vehículo en buen estado de funcionamiento con acta de entrega y registro fotográfico y audiovisual; programar y gestionar el mantenimiento preventivo en los centros autorizados; entregar el estado de cuenta actualizado; y transferir la propiedad si EL ARRENDATARIO ejerce la opción de compra conforme a este contrato.'],
    ['SEXTA. SEGUROS Y RIESGOS', '[SEGURO DE TODO RIESGO Y RESPONSABILIDAD CIVIL: definir por política comercial a cargo de qué parte y bajo qué deducibles]. El ARRENDATARIO responde por los daños no cubiertos que le sean imputables.'],
    ['SÉPTIMA. MORA Y TERMINACIÓN', 'El retraso en el pago del canon causa intereses de mora a la tasa máxima legal permitida y faculta a EL ARRENDADOR para suspender el servicio de mantenimiento y, persistiendo la mora por [N] semanas, para dar por terminado el contrato y exigir la restitución inmediata del vehículo. También son causales de terminación el uso indebido, la información falsa en la solicitud, la cesión o el subarriendo no autorizados y la pérdida de la licencia de conducción. Los pagos de canon no generan propiedad si no se ejerce la opción de compra.'],
    ['OCTAVA. DECLARACIONES Y DATOS PERSONALES', 'EL ARRENDATARIO ratifica la veracidad de la información y de la declaración bajo juramento suministradas en su solicitud, y las autorizaciones de tratamiento de datos, consulta a centrales de riesgo, antecedentes e infracciones y geolocalización firmadas electrónicamente, las cuales hacen parte de este contrato.'],
    ['NOVENA. FIRMA ELECTRÓNICA Y LEY APLICABLE', 'Las partes acuerdan firmar este contrato mediante firma electrónica a través de DocuSign, reconociéndole validez y efectos probatorios, y se rige por la ley colombiana. Las controversias se someterán a la jurisdicción de [CIUDAD DE DOMICILIO CONTRACTUAL].'],
    ['DÉCIMA. TELEMETRÍA ANTIRROBO', 'EL ARRENDATARIO autoriza la instalación y uso en el vehículo de un sistema de telemetría con fines principalmente antirrobo y de recuperación del bien, en los términos de la autorización «Telemetría y localización antirrobo del vehículo» firmada electrónicamente con DocuSign. La ubicación no se usará para cobranza ni sanciones, el acceso es restringido y auditado, los datos se conservan 90 días salvo evidencia de un evento de hurto, y el sistema no inmoviliza el vehículo a distancia. EL ARRENDATARIO se obliga a no retirar, bloquear ni alterar el dispositivo. [Ajustar con asesoría jurídica.]'],
    ['UNDÉCIMA. MANTENIMIENTO PREDICTIVO Y REPUESTOS', 'EL ARRENDATARIO autoriza el cruce de la telemetría del vehículo con el historial de mantenimiento para orientar su forma de conducción y anticipar mantenimientos, y que EL ARRENDADOR gestione por su marketplace la compra y entrega oportuna de los repuestos requeridos (identificados por el VIN) en el domicilio de EL ARRENDATARIO o en un taller aliado, conforme a la autorización «Analítica de conducción y mantenimiento predictivo». Las recomendaciones de conducción son de acompañamiento. [Ajustar con asesoría jurídica.]'],
    ['DUODÉCIMA. NOTIFICACIONES Y COBRO DIGITAL', 'EL ARRENDATARIO autoriza que EL ARRENDADOR le informe y cobre los cánones y demás valores vencidos, y le envíe recordatorios y acuerdos de pago, por WhatsApp, mensaje de texto y correo electrónico, al celular y al correo registrados en el contrato, en los términos de la autorización «Cobro de cuotas vencidas por WhatsApp, mensaje de texto y correo electrónico» firmada con la solicitud y dentro de los días y horarios que fije la ley. EL ARRENDATARIO se obliga a mantener activos y actualizados esos datos; los mensajes enviados a ellos se entienden recibidos. [Revisar con abogado: valor probatorio de la notificación y cláusula de actualización de datos].'],
  ];

  return new Promise((ok, ko) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 56, info: { Title: model ? 'Modelo de contrato' : `Contrato ${number}`, Author: company.name } });
    const chunks = []; doc.on('data', (d) => chunks.push(d)); doc.on('end', () => ok(Buffer.concat(chunks))); doc.on('error', ko);
    const mark = () => { if (!model) return; doc.save().rotate(-35, { origin: [306, 396] }).fillColor('#d9d9d9').font('Helvetica-Bold').fontSize(90).text('MODELO', 110, 350, { lineBreak: false }).restore().fillColor('#000'); };
    doc.on('pageAdded', mark); mark();
    doc.font('Helvetica-Bold').fontSize(14).text(model ? 'MODELO DE CONTRATO DE ARRENDAMIENTO CON OPCION DE COMPRA' : `CONTRATO DE ARRENDAMIENTO CON OPCION DE COMPRA ${number}`, { align: 'center' });
    if (model) doc.moveDown(0.3).font('Helvetica-Oblique').fontSize(8.5).fillColor('#a00').text('Documento informativo sin validez contractual. El texto definitivo se firma electronicamente por DocuSign una vez aprobada la solicitud.', { align: 'center' }).fillColor('#000');
    doc.moveDown(1).font('Helvetica-Bold').fontSize(10).text('ARRENDADOR: ', { continued: true }).font('Helvetica').text(`${company.name}, NIT ${company.nit}${company.repName ? `, representada por ${company.repName}` : ''}${company.address ? `, ${company.address}` : ''}.`);
    doc.font('Helvetica-Bold').text('ARRENDATARIO: ', { continued: true }).font('Helvetica').text(`${A.fullName || BLANK}, ${A.docType || 'CC'} ${A.docNumber || BLANK}, domicilio ${A.address || BLANK}, celular ${A.phone || BLANK}, correo ${A.email || BLANK}.`);
    for (const [t, x] of clauses) { doc.moveDown(0.7).font('Helvetica-Bold').fontSize(10).text(t); doc.font('Helvetica').fontSize(9.5).text(x, { align: 'justify' }); }
    if (doc.y > 600) doc.addPage();
    doc.moveDown(2).font('Helvetica').fontSize(9).text('En constancia, las partes firman electronicamente:');
    const y = doc.y + 50;
    if (!model) doc.fillColor('#fff').fontSize(1).text('/firma_arrendatario/', 56, y - 14).text('/fecha_arrendatario/', 56, y + 20).text('/firma_arrendador/', 330, y - 14).text('/fecha_arrendador/', 330, y + 20).fillColor('#000');
    doc.moveTo(56, y).lineTo(270, y).moveTo(330, y).lineTo(540, y).stroke();
    doc.fontSize(9).text(`EL ARRENDATARIO: ${A.fullName || ''}`, 56, y + 4).text(`EL ARRENDADOR: ${company.repName || company.name}`, 330, y + 4);
    doc.end();
  });
}
