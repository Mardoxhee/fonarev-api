const express = require("express");
const fs = require('fs')
const app = express();
const bp = require('body-parser');
const AccountRouter = require("./routes/accountRoutes");
const AgentRouter = require("./routes/agentRoutes");
const DirectionRouter = require("./routes/directionRoutes");
const ServiceRouter = require("./routes/serviceRoutes");
const DivisionRouter = require("./routes/divisionRoutes");
const entrepriseMineRouter = require("./routes/entrepriseMineRoutes")
const noteDebitRouter = require("./routes/noteDebitRoutes")
const produitsRouter = require("./routes/produitsMine")
const articleRouter = require("./routes/articleRoutes")
const villeRouter = require ("./routes/villeRoutes")
const provinceRouter = require("./routes/provinceRoutes")
const storiesRoutes = require("./routes/storiesRoutes")
const categoryRoutes = require("./routes/categoryMineRoutes")
const participantRouter = require("./routes/participantRoutes")
const candidatureRouter = require("./routes/candidatureRoute")
const notePerceptionRouter = require("./routes/notePerceptionRoutes")
const DocumentRouter = require("./routes/documentRoute")
const gradeRouter = require("./routes/gradeRoutes")
const personneRouter = require("./routes/personneAchargeRoutes")
const marcheRouter = require("./routes/marcheRoutes")
const offreEmploiRouter = require("./routes/offreEmploiRoutes")
const newsletterRouter = require("./routes/newsletterRoutes")
const applicationFormRouter = require("./routes/applicationFormRoutes")
const auditLogRouter = require("./routes/auditLogRoutes")
const roleRouter = require("./routes/roleRoutes")
const auditLogger = require("./middlewares/auditLogger")

app.use('/agents/hrms-import', bp.json({ limit: '8mb' }));
app.use(bp.json())
var cors = require("cors");
app.use(express.json({ limit: '500mb' }));
app.use(express.urlencoded({ limit: '500mb', extended: true }));
const corpsBrut = express.raw({ limit: '500mb', type: '*/*' });
app.use((req, res, next) => {
  if (req.method === 'POST' && /^\/espace-agent\/moi\/dossier\/pieces\/[^/]+\/?$/i.test(req.path)) return next();
  return corpsBrut(req, res, next);
});
app.use(auditLogger);

const allowedOrigins = [
  "https://hrms.fonasite.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:3004",
  "http://127.0.0.1:3004",
  "http://10.140.0.104:3027",
  "http://10.140.0.104:3027/",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://10.140.0.106:5173",
  "http://10.140.0.106:3032",
  ...(process.env.HRMS_360_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean),
];

const corsOptions = {
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
    optionsSuccessStatus: 200,
     // some legacy browsers (IE11, various SmartTVs) choke on 204
  };


  app.get("/", function (req, res) {
    res.send(
      "Welcom to fonarev API========== copy this link to read the documenation of this api ======================== https://docs.google.com/document/d/1qo06FtuJOP4jzVf2ewAspeEGRnIJEly3b4ZzpQ7tGxg/edit?usp=sharing"
    );
  });




const { protect: hrmProtect } = require('./controllers/authController');
const { authorize: hrmAuthorize } = require('./middlewares/hrmAccess');
const hrmPaths = ['/agents', '/accounts', '/roles', '/directions', '/divisions', '/services', '/grades', '/provinces', '/documents', '/personnes', '/logs', '/offres-emploi', '/candidatures', '/formulaires'];
// La même liste d'agents fournit une projection professionnelle aux sessions 360.
app.get('/agents', cors(corsOptions), async (req, res, next) => {
  if (req.query.usage !== 'interim') return next();
  res.set('Cache-Control', 'private, no-store');
  const { identite360, ErreurEspaceAgent } = require('./services/espaceAgentCore');
  try {
    const identite = await identite360(req.get('Authorization'), true);
    if (!identite.email) return res.status(422).json({ message: 'Adresse du compte 360 indisponible.' });
    req.annuaire360 = identite.email;
    res.locals.auditActor = { email: identite.email, firstName: identite.prenom, lastName: identite.nom };
    return require('./controllers/agentController').getAgents(req, res);
  } catch (error) {
    if (error instanceof ErreurEspaceAgent) return res.status(error.status).json({ code: error.code, message: error.message });
    return next(error);
  }
});
// Seuls les libellés sont nécessaires au formulaire 360. Les barèmes restent dans le module RH.
app.get('/grades', cors(corsOptions), async (req, res, next) => {
  if (req.query.usage !== 'affectation') return next();
  res.set('Cache-Control', 'private, no-store');
  const { identite360, ErreurEspaceAgent } = require('./services/espaceAgentCore');
  try {
    await identite360(req.get('Authorization'), false);
    const grade = await require('./models/gradeModel').find({}).select('_id libele').sort('libele').lean();
    return res.json({ grade });
  } catch (error) {
    if (error instanceof ErreurEspaceAgent) return res.status(error.status).json({ code: error.code, message: error.message });
    return next(error);
  }
});
app.use(hrmPaths, cors(corsOptions), (req, res, next) => {
  const path = req.originalUrl.split('?')[0];
  if (/^\/accounts\/(login|sso360|forgotPassword)\/?$/.test(path) || /^\/accounts\/resetPassword\/[^/]+$/.test(path)) return next();
  return hrmProtect(req, res, () => hrmAuthorize(req, res, next));
});

app.use("/public/recruitment", require("./routes/publicRecruitmentRoutes"));
app.use("/espace-agent/moi", cors(corsOptions), require("./routes/espaceAgentRoutes"));

app.use("/agents", cors(corsOptions), AgentRouter);
app.use("/accounts", cors(corsOptions), AccountRouter);
app.use("/directions", cors(corsOptions), DirectionRouter);
app.use("/services", cors(corsOptions), ServiceRouter);
app.use("/divisions", cors(corsOptions), DivisionRouter);
app.use("/entrepriseminieres", cors(corsOptions), entrepriseMineRouter);
app.use("/notededebit", cors(corsOptions), noteDebitRouter);
app.use("/produits-miniers", cors(corsOptions), produitsRouter);
app.use("/articles", cors(corsOptions), articleRouter);
app.use("/villes", cors(corsOptions), villeRouter);
app.use("/provinces", cors(corsOptions),provinceRouter);
app.use("/stories", cors(corsOptions), storiesRoutes);
app.use("/categories-mine", cors(corsOptions), categoryRoutes);
app.use("/participants", cors(corsOptions), participantRouter);
app.use("/candidatures", cors(corsOptions), candidatureRouter);
app.use("/notes-perception", cors(corsOptions), notePerceptionRouter);
app.use("/documents", cors(corsOptions),DocumentRouter);
app.use("/grades", cors(corsOptions),gradeRouter);
app.use("/personnes", cors(corsOptions),personneRouter);
app.use("/marches", cors(corsOptions), marcheRouter);
app.use("/offres-emploi", cors(corsOptions), offreEmploiRouter);
app.use("/newsletters", cors(corsOptions), newsletterRouter);
app.use("/formulaires", cors(corsOptions), applicationFormRouter);
app.use("/logs", cors(corsOptions), auditLogRouter);
app.use("/roles", cors(corsOptions), roleRouter);



module.exports = app;
