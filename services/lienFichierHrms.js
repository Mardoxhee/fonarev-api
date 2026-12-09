const { ErreurEspaceAgent } = require('./espaceAgentCore');
const storage = require('../utils/recruitmentStorage');

const indisponible = () => new ErreurEspaceAgent(502, 'FICHIER_INDISPONIBLE', 'Le stockage HRMS ne peut pas ouvrir cette pièce actuellement.');
const nettoyer = value => typeof value === 'string' ? value.trim().replace(/^\[[^\]]*\]\((https?:\/\/.+)\)$/i, '$1').replace(/\\([&_])/g, '$1').replace(/&amp;/g, '&') : '';

async function resoudre(reference) {
  const base = new URL(process.env.FONAREV_FILE_BASE_ROUTE || 'https://minio2.fonasite.app/minio/files');
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw indisponible();
  const key = nettoyer(reference);
  if (!/^https?:\/\//i.test(key)) {
    const parts = key.split('/');
    if (!key || parts.some(p => !p || p === '.' || p === '..') || /[:\\\x00-\x1f]/.test(key)) throw indisponible();
  }
  try { return await storage.resolve(key); } catch { throw indisponible(); }
}

module.exports = { resoudre };
