const express = require('express');
const { ErreurEspaceAgent, identite360, pointages } = require('../services/espaceAgentCore');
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
router.get('/dossier', lecture(req => espace.dossier(req.agent360.email)));
router.get('/parcours', lecture(req => espace.parcours(req.agent360.email)));
router.get('/remuneration', lecture(req => espace.remuneration(req.agent360.email)));
router.get('/pointages', lecture(req => pointages(req.agent360, req.get('Authorization'), req.query)));
router.post('/lien-piece', lecture(req => espace.lienPiece(req.agent360.email, req.body)));

router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof ErreurEspaceAgent) return res.status(error.status).json({ code: error.code, message: error.message });
  return res.status(500).json({ code: 'LECTURE_HRMS', message: 'HRMS ne peut pas charger cette rubrique actuellement.' });
});

module.exports = router;
