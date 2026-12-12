// Textos legales versionados. REVISAR CON ABOGADO antes de producción.
export const LEGAL_VERSION = 'v1-2026-12';

export function legalTexts(company) {
  const R = `${company.name} (NIT ${company.nit}), responsable del tratamiento, correo ${company.email}`;
  return [
    { id: 'datos_personales', title: 'Tratamiento de datos personales',
      text: `Autorizo de manera previa, expresa e informada a ${R}, para recolectar, almacenar, usar, consultar, circular y suprimir mis datos personales (identificación, contacto, domicilio, ingresos, referencias, historial como conductor de plataformas) con la finalidad de evaluar mi solicitud, ejecutar y administrar el contrato de renta con opción de compra, cobrar, prestar soporte y cumplir obligaciones legales, conforme a la Ley 1581 de 2012 y sus decretos reglamentarios. Conozco mis derechos a conocer, actualizar, rectificar y suprimir mis datos, revocar la autorización y presentar quejas ante la Superintendencia de Industria y Comercio.` },
    { id: 'datos_sensibles', title: 'Datos sensibles y biométricos (fotografías)',
      text: `Autorizo el tratamiento de mis datos sensibles, en particular las fotografías y selfies de mi rostro y documento, con el único fin de verificar mi identidad y mi domicilio. Sé que no estoy obligado a autorizar el tratamiento de datos sensibles, y que de no hacerlo no podré completar la verificación de identidad requerida para esta solicitud.` },
    { id: 'centrales_riesgo', title: 'Consulta y reporte a centrales de riesgo',
      text: `Autorizo de forma previa, expresa e irrevocable mientras subsista la relación comercial, a consultar, solicitar, procesar, suministrar y reportar a Experian Colombia S.A. – DataCrédito y demás operadores de información financiera, crediticia y comercial, mi información de comportamiento crediticio y de cumplimiento de obligaciones, conforme a la Ley 1266 de 2008. Entiendo que el incumplimiento de mis obligaciones podrá ser reportado, previo aviso, como dato negativo.` },
    { id: 'antecedentes', title: 'Consulta de antecedentes',
      text: `Autorizo consultar mis antecedentes judiciales (Policía Nacional de Colombia), fiscales (Contraloría General de la República), disciplinarios (Procuraduría General de la Nación) y demás bases de datos públicas y listas de control aplicables, para evaluar el riesgo de la operación y prevenir el lavado de activos y la financiación del terrorismo.` },
    { id: 'infracciones_transito', title: 'Consulta de infracciones de tránsito',
      text: `Autorizo consultar mi historial de comparendos, multas y partes por infracciones de tránsito (SIMIT, RUNT y autoridades de tránsito), así como el de los vehículos que conduzca bajo este contrato, y que me sean trasladadas las sanciones generadas durante la vigencia del contrato.` },
    { id: 'geolocalizacion', title: 'Geolocalización y registro del vehículo',
      text: `Autorizo la captura de mi ubicación al diligenciar esta solicitud (domicilio y parqueadero), así como la localización y registro fotográfico/audiovisual del vehículo asignado en las entregas, devoluciones y mantenimientos.` },
    { id: 'juramento', title: 'Declaración bajo la gravedad de juramento',
      text: `Declaro bajo la gravedad de juramento, que se entiende prestado con el envío de esta solicitud y mi firma, que: (i) toda la información y documentos suministrados son veraces, completos y actuales; (ii) los teléfonos y líneas reportados están a mi nombre y los referenciados corresponden a personas que me conocen; (iii) he informado todos los vehículos de mi propiedad o bajo mi tenencia; (iv) los recursos con que pagaré provienen de actividades lícitas; y (v) conozco que la información falsa o inexacta es causal de rechazo y de terminación del contrato, y puede acarrear las responsabilidades civiles y penales previstas en la ley colombiana.` },
  ];
}
