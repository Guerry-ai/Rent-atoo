import PDFDocument from 'pdfkit';

// Carta de autorizaciones y declaración juramentada. Los textos "/firma_solicitante/" y "/fecha_firma/" (blancos, 1 pt)
// son anclas para que DocuSign ubique la firma y la fecha.
export function buildAuthorizationPdf({ company, applicant, reference, plan, consents, version }) {
  return new Promise((ok, ko) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 56, info: { Title: `Autorizaciones ${reference}`, Author: company.name } });
    const chunks = []; doc.on('data', (d) => chunks.push(d)); doc.on('end', () => ok(Buffer.concat(chunks))); doc.on('error', ko);
    doc.font('Helvetica-Bold').fontSize(15).text('AUTORIZACIONES Y DECLARACION BAJO LA GRAVEDAD DE JURAMENTO', { align: 'center' });
    doc.moveDown(0.3).font('Helvetica').fontSize(9).fillColor('#444').text(`${company.name} · NIT ${company.nit} · Solicitud ${reference} · Texto ${version}`, { align: 'center' }).fillColor('#000');
    doc.moveDown(1).font('Helvetica-Bold').fontSize(10).text('Solicitante');
    doc.font('Helvetica').fontSize(10).text(`${applicant.fullName} · ${applicant.docType} ${applicant.docNumber} · ${applicant.email} · ${applicant.phone}`);
    doc.moveDown(0.5).font('Helvetica-Bold').text('Operacion solicitada');
    doc.font('Helvetica').text(plan);
    consents.forEach((c, i) => {
      doc.moveDown(0.8).font('Helvetica-Bold').fontSize(10).text(`${i + 1}. ${c.title}`);
      doc.font('Helvetica').fontSize(9).text(c.text, { align: 'justify' });
    });
    if (doc.y > 600) doc.addPage();
    doc.moveDown(1.5).font('Helvetica').fontSize(9).text('Con mi firma electronica acepto de forma expresa todas las autorizaciones y la declaracion anteriores.');
    const y = doc.y + 38;
    doc.fillColor('#fff').fontSize(1).text('/firma_solicitante/', 56, y - 12).text('/fecha_firma/', 360, y - 12).fillColor('#000');
    doc.moveTo(56, y).lineTo(300, y).moveTo(360, y).lineTo(520, y).stroke();
    doc.fontSize(9).text(`Firma: ${applicant.fullName}`, 56, y + 4).text('Fecha de firma', 360, y + 4);
    doc.fontSize(8).fillColor('#555').text('Documento firmado electronicamente mediante DocuSign (Ley 527 de 1999 y Decreto 2364 de 2012).', 56, y + 40, { width: 460 });
    doc.end();
  });
}
