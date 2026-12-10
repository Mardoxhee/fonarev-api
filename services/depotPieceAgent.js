const { createHash } = require('node:crypto');
const { basename, extname } = require('node:path');
const JSZip = require('jszip');
const Agent = require('../models/agentModel');
const Document = require('../models/documentModel');
const stockage = require('../utils/recruitmentStorage');
const { ErreurEspaceAgent } = require('./espaceAgentCore');

const tailleMax = 10 * 1024 * 1024;
const signaturesImage = {
  png: ['89504e470d0a1a0a', 'image/png'], jpg: ['ffd8ff', 'image/jpeg'], jpeg: ['ffd8ff', 'image/jpeg'],
  gif: ['47494638', 'image/gif'],
};
const office = {
  docx: ['word/document.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xlsx: ['xl/workbook.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
};
async function formatFichier(ext, buf) {
  if (ext === 'pdf' && buf.subarray(0, 5).toString() === '%PDF-') return ['pdf', 'application/pdf'];
  const image = signaturesImage[ext];
  if (Array.isArray(image) && buf.subarray(0, 8).toString('hex').startsWith(image[0])) return ['image', image[1]];
  if (ext === 'webp' && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return ['image', 'image/webp'];
  if (Object.hasOwn(office, ext) && buf.subarray(0, 4).toString('hex') === '504b0304') {
    try {
      const zip = await JSZip.loadAsync(buf);
      if (zip.file('[Content_Types].xml') && zip.file(office[ext][0]) && !Object.keys(zip.files).some(p => /vbaProject\.bin$/i.test(p))) return [ext, office[ext][1]];
    } catch { /* Fichier Office incomplet. */ }
  }
  return [];
}

async function enregistrer({ agentId, type }, file, tentative) {
  if (!file?.size || file.size > tailleMax) throw new ErreurEspaceAgent(400, 'FICHIER_ABSENT', 'Choisissez un fichier de 10 Mo maximum.');
  // Les noms UTF-8 transmis par un navigateur arrivent parfois décodés en latin-1 par multipart.
  const original = file.originalname;
  const decode = /[^\x00-\xff]/.test(original) ? original : Buffer.from(original, 'latin1').toString('utf8');
  const nom = basename((decode.includes('\ufffd') ? original : decode).replace(/\\/g, '/')).replace(/[\x00-\x1f\x7f]/g, '').slice(-220);
  const ext = extname(nom).slice(1).toLowerCase();
  const [format, mimeType] = await formatFichier(ext, file.buffer);
  if (!format || (type.acceptedFormats?.length && !type.acceptedFormats.includes(format))) {
    throw new ErreurEspaceAgent(415, 'FORMAT_REFUSE', 'Ce format de fichier ne correspond pas à la pièce demandée.');
  }
  const id = createHash('sha256').update([agentId, type._id, tentative].join('/')).digest('hex').slice(0, 24);
  const filtre = { _id: id, agent: agentId, documentType: type._id };
  if (!await Document.exists(filtre)) {
    let url;
    try { url = await stockage.uploadFile(file.buffer, id + '.' + ext, mimeType); }
    catch { throw new ErreurEspaceAgent(502, 'STOCKAGE_INDISPONIBLE', 'Le service de fichiers HRMS est indisponible. Réessayez le dépôt.'); }
    try {
      await Document.updateOne(filtre, { $setOnInsert: { type: type.name, category: type.category, fileName: nom, mimeType, url, status: 'depose' } }, { upsert: true, runValidators: true });
    } catch (err) {
      if (err.code !== 11000 || !await Document.exists(filtre)) throw err;
    }
  }
  // Un nouvel essai répare aussi un rattachement interrompu après l’enregistrement.
  await Agent.updateOne({ _id: agentId }, { $addToSet: { documents: id } });
  return id;
}

module.exports = { enregistrer, tailleMax };
