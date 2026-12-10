const Agent = require('../models/agentModel');
const Personne = require('../models/personnesEnCharge');
const Document = require('../models/documentModel');
const DocumentType = require('../models/documentTypeModel');
const CareerEvent = require('../models/careerEventModel');
const DisciplinaryEvent = require('../models/disciplinaryEventModel');
const { buildDossierChecklist } = require('../controllers/documentController');
const { buildEntryEvent } = require('../controllers/careerEventController');
const { ErreurEspaceAgent } = require('./espaceAgentCore');

const identite = 'noms prenom postnom matricule photo emailPro emailPerso phone adresse sexe dateNaissance lieuNaissance nationalite etatcivile provinceOrigin';
const affectation = 'fonction grade responsableDirect direction division serviceRef service province lieuRecrutement lieuPrestation regionAffectation mutation';
const contrat = 'statut typeContrat dateEntree dateNotif dateFinContrat datePrevisionnelleRetraite age ageReferenceDate';
const champsRegles = 'etatcivile nombrenfants fonction grade direction service sexe';
const famille = 'nombreConjoints nombrenfants nombrePersonnesCharge personnesPrisesEnChargeFonds';

async function ficheParEmail(email, champs, relations = []) {
  if (!email) throw new ErreurEspaceAgent(422, 'EMAIL_360_ABSENT', 'Votre compte 360 ne contient pas d’adresse e-mail valide pour retrouver votre fiche HRMS.');
  const exact = new RegExp('^\\s*' + email.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&') + '\\s*$', 'i');
  const query = Agent.find({ hrmsArchived: { $ne: true }, $or: [{ emailPro: exact }, { emailPerso: exact }] }).select(champs).limit(2);
  for (const [path, fields] of relations) query.populate(path, fields);
  const matches = await query;
  if (!matches.length) throw new ErreurEspaceAgent(404, 'FICHE_ABSENTE', 'Aucune fiche HRMS ne correspond à ' + email + '. Les RH peuvent vérifier cette adresse dans votre fiche agent.');
  if (matches.length !== 1) throw new ErreurEspaceAgent(409, 'EMAIL_PARTAGE', 'Plusieurs fiches HRMS portent l’adresse ' + email + '. Les RH doivent vérifier le rattachement.');
  return matches[0];
}

async function fiche(email) {
  const agent = await ficheParEmail(email, [identite, affectation, contrat, famille].join(' '), [
    ['direction', 'denomination'], ['division', 'denomination'], ['serviceRef', 'denomination'], ['province', 'nom Province province'],
  ]);
  return { agent: agent.toJSON() };
}

// Les anciennes fiches portent parfois le lien sur l'agent seul. Une référence
// partagée ou attribuée explicitement à une autre personne ne suffit jamais.
async function liensDe(agent, champ) {
  const refs = agent[champ] || [];
  if (!refs.length) return { agent: agent._id };
  const partages = await Agent.distinct(champ, { _id: { $ne: agent._id }, [champ]: { $in: refs } });
  const exclus = new Set(partages.map(String));
  return { $or: [{ agent: agent._id }, { agent: null, _id: { $in: refs.filter(id => !exclus.has(String(id))) } }] };
}

async function dossier(email) {
  const agent = await ficheParEmail(email, 'personnesAcharges documents finsContrat.modalite finsContrat.dateEffet finsContrat.reference finsContrat.observations finsContrat.annexe finsContrat.ancienStatut finsContrat.enregistreLe ' + champsRegles, [['direction', 'denomination']]);
  const [membres, fichiers, types] = await Promise.all([
    liensDe(agent, 'personnesAcharges'), liensDe(agent, 'documents'),
    DocumentType.find({}).select('name code visibility category active required condition sortOrder description acceptedFormats').lean(),
  ]);
  const visibles = types.filter(t => t.visibility === 'agent');
  const [personnesAcharges, documents] = await Promise.all([
    Personne.find(membres).select('prenom nom postnom lien dateNaissance niveauEtude acteNaissance autreDocument').sort('nom prenom').lean(),
    Document.find({ ...fichiers, documentType: { $in: [null, ...visibles.map(t => t._id)] } })
      .select('type documentType category description url fileName mimeType status expiresAt createdAt').sort('-createdAt').lean(),
  ]);
  const parId = new Map(visibles.map(t => [String(t._id), t]));
  const libelle = v => (v || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const pieces = [];
  for (const doc of documents) {
    let type = parId.get(String(doc.documentType));
    if (!doc.documentType && doc.type) {
      const anciens = types.filter(t => [t.name, t.code].some(nom => nom && libelle(nom) === libelle(doc.type)));
      if (anciens.length === 1 && anciens[0].visibility === 'agent') type = anciens[0];
    }
    if (type) pieces.push({ ...doc, documentType: { _id: type._id, name: type.name, visibility: type.visibility } });
  }
  const { checklist } = buildDossierChecklist(agent, visibles, pieces);
  return {
    personnesAcharges, pieces, finsContrat: agent.finsContrat || [],
    rubriques: checklist.map(({ documentType: type, required, documents }) => ({
      _id: type._id, name: type.name, description: type.description, category: type.category,
      required, acceptedFormats: type.acceptedFormats ?? ['pdf', 'image'],
      pieceId: documents.find(piece => piece.url)?._id ?? null,
    })),
    attendues: checklist.filter(item => item.required && !item.submitted).map(item => ({ _id: item.documentType._id, name: item.documentType.name })),
  };
}

async function parcours(email) {
  const agent = await ficheParEmail(email, 'dateEntree');
  const filtre = { agent: agent._id };
  const carriere = CareerEvent.find(filtre).select('type title effectiveDate notificationDate previousGrade newGrade previousFunction newFunction previousDirection newDirection previousDivision newDivision previousService newService description reference documents').sort('-effectiveDate -createdAt');
  for (const path of ['previousDirection', 'newDirection', 'previousDivision', 'newDivision', 'previousService', 'newService']) carriere.populate(path, 'denomination');
  const [careerEvents, disciplinaryEvents] = await Promise.all([
    carriere.lean(),
    DisciplinaryEvent.find(filtre).select('type title eventDate decisionDate status severity facts decision reference documents').sort('-eventDate -createdAt').lean(),
  ]);
  const entree = buildEntryEvent(agent);
  if (entree && !careerEvents.some(e => e.type === 'entree_service')) careerEvents.push(entree);
  return { careerEvents, disciplinaryEvents };
}

async function remuneration(email, champs) {
  if (champs === 'coordonnees') {
    const agent = await ficheParEmail(email, '_id +hrmsFinance');
    return { hrmsFinance: agent.hrmsFinance ?? null };
  }
  if (champs === 'net') {
    const agent = await ficheParEmail(email, '_id +salaireNetAcquis');
    return { salaireNetAcquis: agent.salaireNetAcquis ?? null };
  }
  const agent = await ficheParEmail(email, '_id +hrmsFinance +salaireNetAcquis');
  return { salaireNetAcquis: agent.salaireNetAcquis ?? null, hrmsFinance: agent.hrmsFinance ?? null };
}

async function photo(email) {
  const agent = await ficheParEmail(email, 'photo');
  if (!agent.photo) throw new ErreurEspaceAgent(404, 'PHOTO_ABSENTE', 'Aucune photo dans votre fiche HRMS.');
  return { url: await require('./lienFichierHrms').resoudre(agent.photo) };
}

async function lienPiece(email, body) {
  const { rubrique, reference } = body || {};
  if (!['dossier', 'parcours'].includes(rubrique) || typeof reference !== 'string' || !reference || reference.length > 8192) {
    throw new ErreurEspaceAgent(400, 'PIECE_INVALIDE', 'La référence de la pièce est invalide.');
  }
  let references;
  if (rubrique === 'dossier') {
    const d = await dossier(email);
    references = [...d.pieces.map(p => p.url), ...d.finsContrat.map(f => f.annexe?.url),
      ...d.personnesAcharges.flatMap(p => [p.acteNaissance, p.autreDocument])];
  } else {
    const p = await parcours(email);
    references = [...p.careerEvents, ...p.disciplinaryEvents].flatMap(e => (e.documents || []).map(f => f.url));
  }
  if (!references.includes(reference)) throw new ErreurEspaceAgent(404, 'PIECE_ABSENTE', 'Cette pièce ne figure pas dans votre dossier consultable.');
  return { url: await require('./lienFichierHrms').resoudre(reference) };
}

async function contexteDepot(email, typeId) {
  const agent = await ficheParEmail(email, champsRegles, [['direction', 'denomination']]);
  const type = await DocumentType.findOne({ _id: typeId, visibility: 'agent', active: { $ne: false } }).lean();
  if (!type || !buildDossierChecklist(agent, [type], []).checklist.length) {
    throw new ErreurEspaceAgent(404, 'TYPE_ABSENT', 'Ce type de pièce ne figure pas dans votre dossier.');
  }
  return { agentId: agent._id, type };
}

module.exports = { fiche, dossier, parcours, remuneration, photo, lienPiece, contexteDepot };
