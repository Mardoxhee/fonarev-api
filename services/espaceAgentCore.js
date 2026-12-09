const jwt = require('jsonwebtoken');
const { isEmail } = require('validator');

class ErreurEspaceAgent extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const refus = () => new ErreurEspaceAgent(403, 'ACCES_360_REFUSE', 'Core n’autorise pas l’accès à vos démarches RH dans 360 V4.');
const indisponible = () => new ErreurEspaceAgent(502, 'CORE_INDISPONIBLE', 'Core ne peut pas fournir ces informations actuellement.');
const normaliser = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const actif = u => u && !u.deletedAt && u.isblocked !== true && u.isActivate !== false && u.status !== false;
const emailCore = value => {
  const adresse = normaliser(value);
  return adresse.length <= 254 && isEmail(adresse) ? adresse : '';
};
const cleModule = value => normaliser(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
const idValide = value => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;

function baseCore(value) {
  let url;
  try { url = new URL(value); } catch { /* Erreur de configuration ci-dessous. */ }
  const testLocal = process.env.NODE_ENV === 'development' && url?.origin === 'http://10.140.0.106:8002';
  if (!url || (url.protocol !== 'https:' && !testLocal) || url.username || url.password || url.search || url.hash) {
    throw new ErreurEspaceAgent(503, 'CONFIGURATION_CORE', 'L’adresse de Core doit être configurée sur l’API HRMS.');
  }
  return url.href.replace(/\/+$/, '');
}

async function lireCore(base, path, bearer) {
  let response;
  try {
    response = await fetch(base + path, { headers: { Authorization: bearer, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(12000) });
  } catch { throw indisponible(); }
  if (response.status === 401) throw new ErreurEspaceAgent(401, 'SESSION_360', 'Votre session 360 a expiré ou a été refusée par Core.');
  if (response.status === 403) throw refus();
  if (!response.ok) throw indisponible();
  try { return await response.json(); } catch { throw indisponible(); }
}

// Core peut envelopper les droits et placer l'identité un niveau plus haut.
function lireIdentite(payload, id, parent, depth = 0) {
  if (!payload || typeof payload !== 'object') return null;
  const user = payload.user ?? payload.utilisateur ?? parent;
  if (user && (String(user.id ?? user.userId) !== id || !actif(user))) throw refus();
  if (payload.application) {
    const app = payload.application;
    const droits = payload.authorisation ?? payload.autorisation;
    if (!user || app.status !== true || String(app.id) !== (process.env.FONAREV360_VDG_APPLICATION_ID || '24')
      || cleModule(app.application) !== '360v4' || !Array.isArray(droits)) throw refus();
    const actifs = droits.filter(d => d?.role?.role && !d.role.deletedAt && d.module?.module && !d.module.deletedAt);
    const entree = d => cleModule(d.module.module) === 'accesafonarev360v4';
    const autorise = actifs.every(entree)
      ? actifs.some(d => d.role.privileges?.some(p => p?.privilege === 'ACCEDER_360_V4'))
      : actifs.some(d => ['rh', 'mesdemarchesrh'].includes(cleModule(d.module.module)));
    if (!autorise) throw refus();
    return user;
  }
  if (depth < 3) {
    for (const item of [payload.data, payload.result, payload.authorization, payload.auth]) {
      const found = lireIdentite(item, id, user, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

async function compteCore(base, bearer, id) {
  const directory = await lireCore(base, '/user', bearer);
  if (!Array.isArray(directory?.data)) throw indisponible();
  const candidats = directory.data.filter(u => u && String(u.id) === id);
  if (candidats.length !== 1 || !actif(candidats[0])) throw refus();
  return candidats[0];
}

async function identite360(bearer, demanderEmail) {
  const token = typeof bearer === 'string' && /^Bearer ([^\s]+)$/i.exec(bearer)?.[1];
  const secret = process.env.FONAREV360_JWT_SECRET;
  if (!token || token.length > 32768) throw new ErreurEspaceAgent(401, 'SESSION_360', 'Une session FONAREV 360 est nécessaire.');
  if (!secret || secret === '...') throw new ErreurEspaceAgent(503, 'CONFIGURATION_CORE', 'La vérification de la session 360 doit être configurée sur l’API HRMS.');
  let claims;
  try {
    claims = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      ...(process.env.FONAREV360_JWT_ISSUER && { issuer: process.env.FONAREV360_JWT_ISSUER }),
      ...(process.env.FONAREV360_JWT_AUDIENCE && { audience: process.env.FONAREV360_JWT_AUDIENCE }),
    });
  } catch { throw new ErreurEspaceAgent(401, 'SESSION_360', 'Votre session 360 a expiré ou ne peut pas être vérifiée.'); }
  const signedId = claims.user?.id ?? claims.user?.userId ?? claims.userId;
  if (!idValide(signedId) || !Number.isFinite(claims.exp) || (claims.iat != null && (!Number.isFinite(claims.iat) || claims.iat > Date.now() / 1000 + 30))) {
    throw new ErreurEspaceAgent(401, 'SESSION_360', 'L’identité ou la validité de la session 360 est incomplète.');
  }
  const id = String(signedId);
  const base = baseCore(process.env.CORE_SSO_BASE_URL || process.env.FONAREV360_API_BASE_URL);
  const user = lireIdentite(await lireCore(base, '/user/app/360%20V4/' + id, bearer), id);
  if (!user) throw refus();
  let email = emailCore(user.email);
  if (!email && demanderEmail) email = emailCore((await compteCore(base, bearer, id)).email);
  return {
    id, email,
    prenom: user.prenom, nom: user.nom,
    presenceAgentId: user.presenceAgentId ?? claims.user?.presenceAgentId,
  };
}

function parametresPointages(query) {
  const params = new URLSearchParams();
  for (const [key, defaut, max] of [['page', 1, 100000], ['limit', 25, 100]]) {
    const value = query[key] ?? String(defaut);
    if (typeof value !== 'string' || !idValide(value) || Number(value) > max) throw new ErreurEspaceAgent(400, 'PAGINATION', 'La pagination des pointages est invalide.');
    params.set(key, value);
  }
  for (const key of ['startDate', 'endDate']) {
    const value = query[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
      throw new ErreurEspaceAgent(400, 'PERIODE', 'La période des pointages est invalide.');
    }
    params.set(key, value);
  }
  if (query.startDate && query.endDate && query.startDate > query.endDate) throw new ErreurEspaceAgent(400, 'PERIODE', 'La date de début doit précéder la date de fin.');
  return params;
}

async function pointages(personne, bearer, query) {
  const params = parametresPointages(query);
  const base = baseCore(process.env.FONAREV360_API_BASE_URL || process.env.CORE_SSO_BASE_URL);
  let presence = personne.presenceAgentId;
  if (!idValide(presence)) {
    const compte = await compteCore(base, bearer, personne.id);
    if (personne.email && emailCore(compte.email) !== personne.email) throw refus();
    presence = compte.presenceAgentId;
  }
  if (!idValide(presence)) throw new ErreurEspaceAgent(409, 'POINTAGE_NON_RATTACHE', 'Aucun identifiant de pointage n’est rattaché à votre compte 360.');
  params.set('presenceAgentId', String(presence));
  const data = await lireCore(base, '/tendance-lists?' + params, bearer);
  if (!Array.isArray(data?.results) || data.results.some(r => String(r?.user?.id) !== personne.id)) throw indisponible();
  const { totalPages, totalItems } = data.pagination || {};
  const entier = n => n != null && /^\d+$/.test(String(n)) && Number.isSafeInteger(Number(n));
  if (!entier(totalPages) || !entier(totalItems)) throw indisponible();
  return {
    results: data.results.map(({ id, date, timeIn, timeOut, workedTime, overtime, device }) => ({ id, date, timeIn, timeOut, workedTime, overtime, device })),
    pagination: { totalPages: Number(totalPages), totalItems: Number(totalItems) },
  };
}

module.exports = { ErreurEspaceAgent, identite360, pointages };
