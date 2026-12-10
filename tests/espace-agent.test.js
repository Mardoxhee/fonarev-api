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
  const annuaire = 'http://127.0.0.1:' + server.address().port + '/agents?usage=interim&page=2&limit=5&fields=emailPerso&search=A%2BB';
  assert.equal((await http(annuaire)).status, 401);
  await t.test('GET /agents retourne seulement les champs professionnels pour l’intérim', async sousTest => {
    const collegue = { _id: 'agent-2', matricule: 'RH-012', noms: 'A+B' };
    let filtreUtilise;
    sousTest.mock.method(Agent, 'find', filtre => {
      filtreUtilise = filtre;
      assert.deepEqual(filtre.hrmsArchived, { $ne: true });
      assert.equal(filtre.statut, undefined);
      assert.ok(filtre.$nor[0].emailPro.test(email) && filtre.$nor[1].emailPerso.test(email));
      assert.ok(filtre.$and[0].$or[0].noms.test('A+B') && !filtre.$and[0].$or[0].noms.test('aaab'));
      return {
        select(champs) { assert.equal(champs, '_id noms postnom prenom matricule fonction grade emailPro statut'); return this; },
        sort(ordre) { assert.deepEqual(ordre, { noms: 1, prenom: 1, _id: 1 }); return this; },
        skip(n) { assert.equal(n, 5); return this; }, limit(n) { assert.equal(n, 5); return this; },
        lean: async () => [collegue],
      };
    });
    sousTest.mock.method(Agent, 'countDocuments', filtre => { assert.deepEqual(filtre, filtreUtilise); return 6; });
    const reponse = await http(annuaire, { headers: { Authorization: 'Bearer ' + token } });
    assert.match(reponse.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await reponse.json(), { status: 'Success', agents: [collegue], totalAgents: 6, page: 2, limit: 5 });
  });
  await t.test('catalogue de grades et dépôt personnel par type configuré', async st => {
    const typeId = '000000000000000000000abc';
    const type = { _id: typeId, visibility: 'agent', active: true, name: 'Attestation', acceptedFormats: ['pdf'], category: 'identite', required: true };
    const Grade = require('../models/gradeModel');
    st.mock.method(Grade, 'find', () => ({
      select(champs) { assert.equal(champs, '_id libele'); return this; }, sort() { return this; }, lean: async () => [{ _id: 'g1', libele: 'Attaché' }],
    }));
    const base = 'http://127.0.0.1:' + server.address().port;
    const grades = await http(base + '/grades?usage=affectation&fields=salaire', { headers: { Authorization: 'Bearer ' + token } });
    assert.deepEqual(await grades.json(), { grade: [{ _id: 'g1', libele: 'Attaché' }] });
    let visible = true, piece, attachments = 0;
    st.mock.method(DocumentType, 'findOne', filter => {
      assert.deepEqual(filter, { _id: typeId, active: { $ne: false }, visibility: 'agent' });
      return query(visible ? type : null);
    });
    st.mock.method(Document, 'exists', async () => !!piece);
    st.mock.method(Document, 'updateOne', async (where, update) => {
      assert.equal(where.agent, agent._id); assert.equal(where.documentType, typeId);
      piece = update.$setOnInsert; assert.equal(piece.status, 'depose'); assert.equal(piece.fileName, 'pièce de résidence.pdf');
    });
    st.mock.method(Agent, 'updateOne', async (filter, update) => {
      assert.deepEqual(filter, { _id: agent._id }); assert.match(update.$addToSet.documents, /^[a-f0-9]{24}$/); attachments++;
    });
    const upload = st.mock.method(require('../utils/recruitmentStorage'), 'uploadFile', async (bytes, filename, mime) => {
      assert.equal(mime, 'application/pdf'); assert.match(filename, /^[a-f0-9]{24}\.pdf$/); return 'test/attestation.pdf';
    });
    const envoyer = (contenu, extra = false) => {
      const form = new FormData(); form.append('file', new Blob([contenu], { type: 'application/pdf' }), 'pièce de résidence.pdf');
      if (extra) form.append('agent', 'autre');
      return http(base + '/espace-agent/moi/dossier/pieces/' + typeId, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': 'a'.repeat(32) }, body: form });
    };
    visible = false; assert.equal((await envoyer('%PDF-1.7')).status, 404);
    visible = true; type.condition = { field: 'grade', operator: 'equals', value: 'Direction' };
    assert.equal((await envoyer('%PDF-1.7')).status, 404);
    delete type.condition;
    assert.equal((await envoyer('image')).status, 415);
    assert.equal((await envoyer('%PDF-1.7', true)).status, 400);
    const ok = await envoyer('%PDF-1.7'); assert.equal(ok.status, 201);
    const id = (await ok.json()).id;
    assert.deepEqual(await (await envoyer('%PDF-1.7')).json(), { id });
    assert.equal(upload.mock.callCount(), 1); assert.equal(attachments, 2);
  });
  const response = await get('?email=autre%40example.test');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal((await response.json()).agent.matricule, 'RH-7');
  assert.deepEqual(await (await get('/remuneration')).json(), { salaireNetAcquis: 0, hrmsFinance: agent.hrmsFinance });
  assert.deepEqual(await (await get('/remuneration?champs=net')).json(), { salaireNetAcquis: 0 });
  assert.deepEqual(await (await get('/remuneration?champs=coordonnees')).json(), { hrmsFinance: agent.hrmsFinance });
  assert.equal((await (await get('/photo?agentId=autre')).json()).code, 'PHOTO_ABSENTE');
  lignes = [{ ...agent, photo: 'https://minio2.fonasite.app/portraits/recette.jpg' }];
  assert.deepEqual(await (await get('/photo?agentId=autre')).json(), { url: lignes[0].photo });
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
