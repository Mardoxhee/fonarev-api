const express = require('express');
const { ErreurEspaceAgent, identite360, pointages } = require('../services/espaceAgentCore');
const multer = require('multer');
const depot = require('../services/depotPieceAgent');
const espace = require('../services/espaceAgentDossier');
const router = express.Router();

router.use(async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    req.agent360 = await identite360(req.get('Authorization'), !/^\/pointages\/?$/.test(req.path));
    const { email, prenom, nom } = req.agent360;
    res.locals.auditActor = { email, firstName: prenom, lastName: nom };
    next();
  } catch (error) { next(error); }
});

function lecture(charger) {
  return async (req, res, next) => {
    try { res.json(await charger(req)); } catch (error) { next(error); }
  };
}

router.get('/', lecture(req => espace.fiche(req.agent360.email)));
router.get('/photo', lecture(req => espace.photo(req.agent360.email)));
router.get('/dossier', lecture(req => espace.dossier(req.agent360.email)));
const recevoir = multer({ limits: { fileSize: depot.tailleMax, files: 1, fields: 0, parts: 2 } }).single('file');
router.post('/dossier/pieces/:typeId', async (req, res, next) => {
  try {
    const tentative = req.get('Idempotency-Key');
    if (!/^[a-f\d]{32}$/i.test(tentative || '') || !/^[a-f\d]{24}$/i.test(req.params.typeId)) {
      throw new ErreurEspaceAgent(400, 'DEPOT_INVALIDE', 'Le type de pièce ou la référence de dépôt est invalide.');
    }
    const contexte = await espace.contexteDepot(req.agent360.email, req.params.typeId);
    await new Promise((ok, fail) => recevoir(req, res, e => e ? fail(e) : ok()));
    const id = await depot.enregistrer(contexte, req.file, tentative);
    res.status(201).json({ id });
  } catch (error) {
    if (error instanceof multer.MulterError) {
      const lourd = error.code === 'LIMIT_FILE_SIZE';
      return next(new ErreurEspaceAgent(lourd ? 413 : 400, 'FICHIER_INVALIDE', lourd
        ? 'Le fichier dépasse la limite de 10 Mo.' : 'Choisissez un seul fichier pour cette pièce.'));
    }
    next(error);
  }
});
router.get('/parcours', lecture(req => espace.parcours(req.agent360.email)));
router.get('/remuneration', lecture(req => espace.remuneration(req.agent360.email, req.query.champs)));
router.get('/pointages', lecture(req => pointages(req.agent360, req.get('Authorization'), req.query)));
router.post('/lien-piece', lecture(req => espace.lienPiece(req.agent360.email, req.body)));

router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof ErreurEspaceAgent) return res.status(error.status).json({ code: error.code, message: error.message });
  return res.status(500).json({ code: 'LECTURE_HRMS', message: 'HRMS ne peut pas charger cette rubrique actuellement.' });
});

module.exports = router;
