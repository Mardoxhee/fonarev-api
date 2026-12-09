const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const jwt = require('jsonwebtoken');
const Agent = require('../models/agentModel');
const Personne = require('../models/personnesEnCharge');
const Document = require('../models/documentModel');
const DocumentType = require('../models/documentTypeModel');
const Career = require('../models/careerEventModel');
const Discipline = require('../models/disciplinaryEventModel');
const AuditLog = require('../models/auditLogModel');
const app = require('../app');
const espace = require('../services/espaceAgentDossier');

function query(rows) {
  return { select() { return this; }, limit() { return this; }, populate() { return this; }, sort() { return this; },
    lean: async () => rows, then: (ok, fail) => Promise.resolve(rows).then(ok, fail) };
}
const email = 'alix.rh+test@example.test';
const agent = { _id: 'a1', matricule: 'RH-7', emailPerso: '  ALIX.RH+TEST@EXAMPLE.TEST ', dateEntree: '2020-04-02', salaireNetAcquis: 0,
  hrmsFinance: { banque: 'Banque de test' }, toJSON() { return { _id: this._id, matricule: this.matricule, emailPerso: this.emailPerso }; } };
const droits = [{ role: { role: 'AGENT', privileges: [{ privilege: 'ACCEDER_360_V4' }] }, module: { module: 'ACCÈS À FONAREV 360 V4' } }];

test('routes HTTP de l’agent avec session Core, fiche, paie et pointages indépendants', async t => {
  process.env.FONAREV360_JWT_SECRET = 'secret-de-recette';
  process.env.CORE_SSO_BASE_URL = 'https://core.example.test';
  process.env.FONAREV360_API_BASE_URL = 'https://pointages.example.test';
  delete process.env.FONAREV360_JWT_ISSUER;
  delete process.env.FONAREV360_JWT_AUDIENCE;
  const token = jwt.sign({ user: { id: 7, email: 'ancien@example.test' } }, process.env.FONAREV360_JWT_SECRET, { expiresIn: '5m' });
  let user = { id: 7, email }, permissions = droits, lignes = [agent], rowId = 7, emailAnnuaire = email;
  let requetesMongo = 0;
  const appels = [];
  t.mock.method(AuditLog, 'create', async () => ({}));
  t.mock.method(Agent, 'find', filtre => {
    requetesMongo++;
    assert.deepEqual(filtre.hrmsArchived, { $ne: true });
    const pro = filtre.$or[0].emailPro, perso = filtre.$or[1].emailPerso;
    assert.ok(pro.test(agent.emailPerso) && perso.test(agent.emailPerso));
    assert.ok(!pro.test('alixXrh+test@example.test') && !perso.test('x' + email));
    return query(lignes);
  });
  const http = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);
    appels.push(u);
    assert.equal(options.headers.Authorization, 'Bearer ' + token);
    if (u.host === 'core.example.test' && u.pathname === '/user/app/360%20V4/7') {
      return Response.json({ data: { user, application: { id: 24, application: '360 V4', status: true }, authorisation: permissions } });
    }
    if (u.pathname === '/user') return Response.json({ data: [{ id: 8, email: 'autre@example.test', presenceAgentId: 42 }, { id: 7, email: emailAnnuaire, presenceAgentId: 33 }] });
    assert.equal(u.host, 'pointages.example.test');
    assert.equal(u.pathname, '/tendance-lists');
    assert.equal(u.searchParams.get('presenceAgentId'), '33');
    return Response.json({ results: [{ id: 83, user: { id: rowId }, date: '2026-09-10', timeIn: '08:00', timeOut: '16:00', overtime: 0 }],
      pagination: { totalItems: 28, totalPages: 2 } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const get = (path = '', jeton = token) => http('http://127.0.0.1:' + server.address().port + '/espace-agent/moi' + path,
    { headers: jeton ? { Authorization: 'Bearer ' + jeton } : {} });
  assert.equal((await get('', '')).status, 401);
  assert.equal((await get('', jwt.sign({ user: { id: 7 } }, 'autre-cle', { expiresIn: '5m' }))).status, 401);
  assert.equal(appels.length, 0);
  const response = await get('?email=autre%40example.test');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal((await response.json()).agent.matricule, 'RH-7');
  assert.deepEqual(await (await get('/remuneration')).json(), { salaireNetAcquis: 0, hrmsFinance: agent.hrmsFinance });
  lignes = [agent, { ...agent, _id: 'a2' }];
  assert.equal((await (await get()).json()).code, 'EMAIL_PARTAGE');
  lignes = [];
  assert.equal((await (await get()).json()).code, 'FICHE_ABSENTE');
  const avantPointages = requetesMongo;
  const p = await get('/pointages?page=2&limit=25&startDate=2026-09-01&endDate=2026-09-30');
  assert.equal(p.status, 200);
  const data = await p.json();
  assert.equal(data.results[0].user, undefined);
  assert.equal(data.results[0].overtime, 0);
  assert.equal(data.pagination.totalItems, 28);
  assert.equal(appels.at(-1).searchParams.get('page'), '2');
  assert.equal(appels.at(-1).searchParams.get('startDate'), '2026-09-01');
  assert.equal(requetesMongo, avantPointages);
  user = { ...user, presenceAgentId: 33 };
  const avant = appels.length;
  rowId = 8;
  assert.equal((await get('/pointages')).status, 502);
  assert.equal(appels.slice(avant).some(u => u.pathname === '/user'), false);
  assert.equal((await get('/pointages?startDate=2026-02-30')).status, 400);
  assert.equal((await get('/pointages?page=0')).status, 400);
  user = { id: 7 };
  assert.equal((await (await get()).json()).code, 'FICHE_ABSENTE');
  emailAnnuaire = '';
  assert.equal((await (await get()).json()).code, 'EMAIL_360_ABSENT');
  user = { id: 8, email };
  assert.equal((await get()).status, 403);
  user = { id: 7, email };
  permissions = [{ role: { role: 'AGENT', privileges: [] }, module: { module: 'Finances' } }];
  assert.equal((await get()).status, 403);
  permissions[0].module.module = 'Mes démarches RH';
  assert.equal((await get()).status, 404);
});

test('le dossier limite les pièces, les liens et les événements aux informations partageables de la fiche', async t => {
  t.mock.method(Agent, 'find', () => query([agent]));
  t.mock.method(Personne, 'find', filtre => { assert.deepEqual(filtre, { agent: agent._id }); return query([]); });
  const types = [
    { _id: 'v', name: 'Attestation', visibility: 'agent', required: true },
    { _id: 'm', name: 'Certificat', visibility: 'medical', required: true },
    { _id: 'a', name: 'Acte', visibility: 'agent', required: true },
  ];
  t.mock.method(DocumentType, 'find', () => query(types));
  t.mock.method(Document, 'find', filtre => {
    assert.equal(filtre.agent, agent._id);
    assert.ok(!filtre.documentType.$in.includes('m'));
    return query([{ _id: '1', documentType: 'v', type: 'Attestation', url: 'agents/test.pdf' },
      { _id: '2', type: 'Certificat', url: 'prive.pdf' }, { _id: '3', type: 'attestation' }]);
  });
  t.mock.method(Career, 'find', f => { assert.deepEqual(f, { agent: agent._id }); return query([]); });
  t.mock.method(Discipline, 'find', f => { assert.deepEqual(f, { agent: agent._id }); return query([]); });
  const data = await espace.dossier(email);
  assert.deepEqual(data.pieces.map(p => p._id), ['1', '3']);
  assert.deepEqual(data.attendues.map(p => p.name), ['Acte']);
  assert.equal((await espace.parcours(email)).careerEvents[0].type, 'entree_service');
  await assert.rejects(espace.lienPiece(email, { rubrique: 'dossier', reference: 'prive.pdf' }), { status: 404 });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://minio2.fonasite.app/minio/files/agents/test.pdf');
    assert.equal(options.headers.Authorization, undefined);
    return Response.json({ data: { src: 'https://minio.360.fonasite.app/fichiers/test.pdf' } });
  });
  assert.deepEqual(await espace.lienPiece(email, { rubrique: 'dossier', reference: 'agents/test.pdf' }), { url: 'https://minio.360.fonasite.app/fichiers/test.pdf' });
});
