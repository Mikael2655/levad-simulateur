/* ============================================================
   Application — saisie, calcul en direct, exports Excel & PPTX.
   Tout reste dans le navigateur.
   ============================================================ */

let STATE = null;
let CURRENT_USER = null;
let ADMIN = false;
let SHOW_ARCHIVED = false;
let SAVED_USER_FILTER = ""; // admin : userId sélectionné pour la liste des simulations enregistrées, "" = tous
let SAVED_SORT = "date";      // tri de la liste des simulations enregistrées : "date" ou "client"
let SAVED_STATUS_FILTER = ""; // "" = tous, "pending" = propositions en cours, "sold" = dossiers signés
let COEFF_UNLOCKED = false;   // barème masqué tant que non déverrouillé
let CATALOG = null;           // catalogue Canon (assets/catalog.json), chargé à la demande
let CATALOG_META = null;      // { tariffMonth } (assets/catalog-meta.json), chargé à la demande
let CONFIG_MID = null;        // machine en cours d'édition dans le configurateur
let CONFIG_DRAFT = null;      // { category, machine, items: { [clé]: {designation,price,qty} } }
let SHOW_MARGINS = false;     // écran « Marges » (cumul par utilisateur) affiché ?
let SHOW_ADMIN = false;       // écran « Administration » (utilisateurs + taux de remise Canon) affiché ? admin uniquement
let MARGINS_USER_FILTER = ""; // admin : userId sélectionné, "" = tous
let MARGINS_MONTH = "";       // mois consulté ("YYYY-MM"), "" = mois en cours
let MANUAL_SALE_OPEN = false; // formulaire « vente en saisie libre » ouvert ?
let MANUAL_SALE_EDIT_ID = ""; // id de la vente manuelle en cours de modification, "" = nouvelle vente
let DATE_MODAL_SIM = "";      // id de la simulation dont on édite la date de signature
let LOADED_SIM_ID = "";       // id de la simulation actuellement chargée (« Charger »), "" = nouvelle saisie
let MARGINS_VIEW = "quoted";  // admin : "real" (Réalité, marge réelle avec markup) ou "quoted" (Simulateur, par défaut — ce que les autres utilisateurs voient toujours)
let REAL_EDIT_KEY = "";       // "<simId>::<mIdx>" en cours d'édition dans le formulaire marge réelle, "" = fermé
let QUOTED_EDIT_KEY = "";     // "<simId>::<mIdx>" en cours de correction du rachat dans le simulateur (vue Simulateur), "" = fermé
let SHOW_PORTFOLIO = false;      // écran « Portefeuille » (propositions en cours) affiché ?
let PORTFOLIO_USER_FILTER = "";  // admin : userId sélectionné, "" = tous
let PORTFOLIO_MONTH_FILTER = ""; // "" = tous, "M" / "M+1" / "M+2"
let MANUAL_DEAL_OPEN = false;    // formulaire « affaire en saisie libre » (portefeuille) ouvert ?
let MANUAL_DEAL_EDIT_ID = "";    // id de l'affaire manuelle en cours de modification, "" = nouvelle affaire
// Intitulé de la colonne « Matériel proposé » du portefeuille : renommable (texte long mais
// important), préférence locale au poste (pas synchronisée entre utilisateurs).
let PORTFOLIO_MACHINE_LABEL = (() => { try { return localStorage.getItem("levad_portfolio_machine_label") || "Matériel proposé"; } catch (e) { return "Matériel proposé"; } })();

const NUM = "num", TXT = "txt";

/* -------------------- Démarrage & connexion -------------------- */
async function start() {
  const scr = document.getElementById("screen");
  if (scr) scr.innerHTML = `<section class="card"><p class="muted">Chargement…</p></section>`;
  await Store.init();
  Store.onUpdate = () => {
    if (!CURRENT_USER) return;
    if (SHOW_MARGINS) { renderMargins(); return; }
    if (SHOW_PORTFOLIO) { renderPortfolio(); return; }
    if (SHOW_ADMIN) { renderAdminScreen(); return; }
    renderSaved();
  };
  await initAuth();
  await boot();
}
async function boot() {
  CURRENT_USER = getCurrentUser();
  if (CURRENT_USER) {
    ADMIN = !!CURRENT_USER.isAdmin;
    STATE = loadDraftFor(CURRENT_USER);
    // Par défaut à l'ouverture/au rafraîchissement : l'utilisateur connecté
    // (pertinent pour l'admin, qui peut sinon voir tout le monde) et le
    // statut "Propositions en cours".
    SAVED_USER_FILTER = CURRENT_USER.id;
    SAVED_STATUS_FILTER = "pending";
    renderApp();
  } else {
    renderLogin();
  }
  updateTopbar();
}

/* Onglet actif : "simulateur" tant qu'aucun écran plein (Marges/Portefeuille/
   Administration) n'est affiché. */
function activeNav() {
  if (SHOW_ADMIN) return "admin";
  if (SHOW_MARGINS) return "margins";
  if (SHOW_PORTFOLIO) return "portfolio";
  return "simulateur";
}
function updateTopbar() {
  const chip = document.getElementById("user-chip");
  const nav = document.getElementById("main-nav");
  const userMenu = document.getElementById("user-menu");
  const adminBtn = document.getElementById("admin-btn");
  if (chip) chip.textContent = CURRENT_USER ? (CURRENT_USER.name + (CURRENT_USER.isAdmin ? " - Admin" : "")) : "";
  if (nav) nav.hidden = !CURRENT_USER;
  if (userMenu) userMenu.hidden = !CURRENT_USER;
  if (adminBtn) adminBtn.hidden = !(CURRENT_USER && ADMIN);
  const active = activeNav();
  document.querySelectorAll(".nav-link").forEach((el) => el.classList.toggle("active", el.dataset.nav === active));
}

/* Modale de saisie de la date de signature (calendrier + bouton « Aujourd'hui »)
   + périodicité réellement signée (trimestrielle par défaut : basculer le
   simulateur en mensuel sert le plus souvent qu'à présenter l'offre au
   client, sans que le contrat signé soit mensuel pour autant — la
   majoration de 1,5% ne doit donc pas s'appliquer par défaut dans les
   marges). */
function openDateModal(simId, defaultIso, defaultPeriodicite) {
  DATE_MODAL_SIM = simId;
  document.getElementById("date-modal-input").value = defaultIso || todayISO();
  document.getElementById("date-modal-periodicite").value = defaultPeriodicite || "T";
  document.getElementById("date-modal").hidden = false;
}
function closeDateModal() {
  DATE_MODAL_SIM = "";
  document.getElementById("date-modal").hidden = true;
}

/* Nom de base d'une simulation, sans le suffixe de version (« … v2 », « … v3 »…). */
function baseSimName(name) {
  return String(name || "").replace(/\s+v\d+$/i, "").trim();
}
/* Prochain nom de version disponible pour ce nom de base (v2, v3, …), en
   tenant compte des versions déjà enregistrées par cet utilisateur. */
function nextVersionedName(name, userId) {
  const base = baseSimName(name);
  const used = new Set([1]);
  loadSims().filter((x) => x.userId === userId).forEach((x) => {
    if (baseSimName(x.name) === base) {
      const m = /\sv(\d+)$/i.exec(x.name || "");
      used.add(m ? parseInt(m[1], 10) : 1);
    }
  });
  let n = 2; while (used.has(n)) n++;
  return `${base} v${n}`;
}

/* Modale proposée à l'enregistrement d'une simulation chargée : remplacer
   l'existante ou créer une nouvelle version (v2, v3…). */
function openSaveModal(loaded) {
  const nextName = nextVersionedName(loaded.name, loaded.userId);
  document.getElementById("save-modal-text").textContent =
    `« ${loaded.name} » a été chargée. Remplacer cette simulation par la saisie actuelle, ou l'enregistrer comme une nouvelle version ?`;
  const btn = document.querySelector('[data-action="save-modal-newversion"]');
  btn.textContent = `＋ Nouvelle version (${nextName})`;
  btn.dataset.nextName = nextName;
  document.getElementById("save-modal").hidden = false;
}
function closeSaveModal() {
  document.getElementById("save-modal").hidden = true;
}

/* -------------------- Nouvelle simulation : choix du type -------------------- */
/* "+ Nouvelle" demande d'abord SA-SP ou SP simple, puis (si SP simple) Location ou
   Achat, avant de créer la simulation vierge avec ces réglages. */
function renderNewSimModalStep(step) {
  const body = document.getElementById("new-sim-modal-body");
  if (step === "finance") {
    body.innerHTML = `
      <p class="muted small">La solution proposée est-elle en location (financée, avec loyer) ou vendue directement (achat) ?</p>
      <div class="actions">
        <button class="btn primary small" data-action="new-sim-pick-finance" data-value="location">Location (financement)</button>
        <button class="btn small" data-action="new-sim-pick-finance" data-value="achat">Achat (prix direct)</button>
        <button class="btn ghost small" data-action="new-sim-cancel">Annuler</button>
      </div>`;
    return;
  }
  body.innerHTML = `
    <p class="muted small">Cette simulation va-t-elle comparer la situation actuelle du client à une proposition, ou présenter uniquement la proposition ?</p>
    <div class="actions">
      <button class="btn primary small" data-action="new-sim-pick-type" data-value="sasp">SA-SP (comparaison)</button>
      <button class="btn small" data-action="new-sim-pick-type" data-value="sp">SP simple (proposition seule)</button>
      <button class="btn ghost small" data-action="new-sim-cancel">Annuler</button>
    </div>`;
}
function openNewSimModal() {
  renderNewSimModalStep("type");
  document.getElementById("new-sim-modal").hidden = false;
}
function closeNewSimModal() {
  document.getElementById("new-sim-modal").hidden = true;
}
function createNewSim(offerType, financeMode) {
  const fresh = defaultState();
  fresh.offerType = offerType; fresh.financeMode = financeMode;
  fresh.company = {
    ...fresh.company, repName: CURRENT_USER.name || "", repTitle: CURRENT_USER.title || "",
    repPhone: CURRENT_USER.phone || "01 70 72 19 40", repMobile: CURRENT_USER.mobile || "",
    repEmail: CURRENT_USER.email || "", repEmailManual: !!CURRENT_USER.email,
  };
  STATE = fresh; LOADED_SIM_ID = ""; saveState(STATE); renderApp(); flash("Nouvelle simulation.");
}

/* -------------------- Configurateur Canon -------------------- */
const DEFAULT_CFG_CATEGORY = "OFFICE - SYSTEMES D'IMPRESSION COULEUR";
const DEFAULT_CFG_MACHINE = "imageFORCE C611";
function configItemKey(section, designation) { return section + "||" + designation; }
function configTotal() {
  const sum = Object.values(CONFIG_DRAFT.items).reduce((a, it) => a + it.price * it.qty, 0);
  // évite les artefacts d'arrondi flottant (ex. 2355,2000000000003) qui se
  // retrouvaient dans le champ Prix machine une fois le total appliqué.
  return Math.round(sum * 100) / 100;
}
function configMachine() {
  const machines = CATALOG && CATALOG[CONFIG_DRAFT.category];
  return machines && machines.find((x) => x.name === CONFIG_DRAFT.machine);
}
function configAllItems(mach) {
  return mach ? [...mach.engine, ...mach.accessories] : [];
}
function configSectionOf(mach, item) {
  return mach && mach.engine.includes(item) ? "engine" : "accessories";
}
function configCheckedDesigs() {
  return Object.values(CONFIG_DRAFT.items).map((it) => it.designation);
}

/* Repérage « OBLIGATOIRE : … » / « INCOMPATIBILITE : … » dans le descriptif
   (texte OCR, cf. tools/parse_canon_catalog.py) pour bloquer les sélections
   incompatibles et cocher automatiquement les articles requis. */
function normDesig(s) {
  return String(s || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ").trim();
}
function matchDesignation(phrase, allItems) {
  const np = normDesig(phrase);
  if (!np) return null;
  let best = null;
  for (const it of allItems) {
    const nd = normDesig(it.designation);
    if (nd && (nd === np || np.includes(nd) || nd.includes(np))) {
      if (!best || nd.length > normDesig(best.designation).length) best = it;
    }
  }
  return best;
}
function extractClause(description, label) {
  if (!description) return "";
  const re = new RegExp(label + "\\s*:?\\s*([\\s\\S]*?)(?=(?:OBLIGATOIRE|INCOMPATIBILITE)\\s*:|$)", "i");
  const m = description.match(re);
  return m ? m[1].trim() : "";
}
function incompatibleDesignations(description, allItems) {
  const clause = extractClause(description, "INCOMPATIBILITE");
  if (!clause) return [];
  return clause.split(/\s+ET\s+|\/|,/i).map((p) => matchDesignation(p.trim(), allItems))
    .filter(Boolean).map((it) => it.designation);
}
function obligatoireGroups(description, allItems) {
  const clause = extractClause(description, "OBLIGATOIRE").replace(/\.\s*$/, "");
  if (!clause) return [];
  const parenGroups = [...clause.matchAll(/\(([^()]*)\)/g)].map((m) => m[1]);
  const rawGroups = parenGroups.length ? parenGroups : clause.split(/\s+ET\s+/i);
  return rawGroups
    .map((g) => g.split(/\s+OU\s+/i).map((p) => matchDesignation(p.trim(), allItems)).filter(Boolean).map((it) => it.designation))
    .filter((g) => g.length);
}
/* Le catalogue (assets/catalog.json) ne stocke que le prix public BRUT de
   chaque article ("pricePublic") + le statut Wi-Fi de la machine
   ("wifiIncluded"). Le prix effectif (.price = taux commercial, .priceReel
   = taux réel) est calculé ici, par gamme, à partir des taux réglés dans
   l'onglet Administration (currentDiscountRates()) — jamais figé dans le
   fichier, pour pouvoir changer un taux sans régénérer le catalogue. */
function rateGroupFor(wifiIncluded, isEngine) {
  const r = currentDiscountRates();
  return wifiIncluded ? r.wifiIncluded : (isEngine ? r.optionEngine : r.optionAccessory);
}
function applyDiscountRate(pricePublic, ratePct) {
  return Math.round(num(pricePublic) * (1 - num(ratePct) / 100) * 100) / 100;
}
function priceCatalogItem(it, wifiIncluded, isEngine) {
  const group = rateGroupFor(wifiIncluded, isEngine);
  it.price = applyDiscountRate(it.pricePublic, group.commercial);
  it.priceReel = applyDiscountRate(it.pricePublic, group.reel);
}
/* Recalcule .price/.priceReel de tout le catalogue déjà chargé — à appeler
   après un changement de taux dans l'onglet Administration pour que le
   configurateur reflète immédiatement le nouveau taux, sans recharger
   catalog.json. Si wifiIncluded est ambigu (null, modèle à vérifier), aucune
   remise n'est appliquée (prix public affiché tel quel). */
function repriceCatalog() {
  if (!CATALOG) return;
  Object.values(CATALOG).forEach((machines) => machines.forEach((mach) => {
    mach.engine.forEach((it) => priceCatalogItem(it, mach.wifiIncluded, true));
    mach.accessories.forEach((it) => priceCatalogItem(it, mach.wifiIncluded, false));
  }));
}
/* Charge le catalogue Canon et son étiquette de mois (assets/catalog-meta.json,
   ex. { "tariffMonth": "2026-11" }) une seule fois, en cache pour la session. */
async function ensureCatalog() {
  if (!CATALOG) { CATALOG = await (await fetch("assets/catalog.json")).json(); repriceCatalog(); }
  if (!CATALOG_META) {
    try { CATALOG_META = await (await fetch("assets/catalog-meta.json")).json(); }
    catch (e) { CATALOG_META = { tariffMonth: "" }; } // absent : pas de suivi de tarif possible
  }
}
/* Prix réel (taux réel, catalogue courant) d'une machine configurée via le
   configurateur — pour la marge réelle (Marges / vue Réalité). null si la
   machine n'a pas de configuration, ou si un article n'y est plus trouvable
   (pas d'approximation partielle : on préfère retomber sur la valeur du
   simulateur plutôt qu'un total silencieusement incomplet). */
function realPriceForMachineConfig(cfg) {
  if (!cfg || !CATALOG || !Array.isArray(cfg.items) || !cfg.items.length) return null;
  const mach = (CATALOG[cfg.category] || []).find((x) => x.name === cfg.machine);
  if (!mach) return null;
  const allItems = [...mach.engine, ...mach.accessories];
  let total = 0;
  for (const it of cfg.items) {
    const found = allItems.find((x) => x.designation === it.designation);
    if (!found) return null;
    total += found.priceReel * it.qty;
  }
  return Math.round(total * 100) / 100;
}
/* Actualise le prix machine d'une machine configurée via le configurateur si le
   tarif Canon ou le taux de remise ont changé depuis sa configuration
   (catalogue réétiqueté d'un mois sur l'autre, ou taux modifié dans
   l'onglet Administration) — ne recherche que dans le catalogue ACTUEL (pas
   d'historique des anciens catalogues/taux à conserver). Le loyer proposé
   au client ne change JAMAIS : c'est la marge qui absorbe l'écart de prix,
   quel que soit le mode de calcul (`force` = toujours réactualiser, même si
   rien n'a changé — utilisé à la signature pour appliquer le tarif/taux du
   mois de signature). Renvoie null si rien à faire, sinon { notFound, marginNegative }. */
async function refreshMachineTariff(m, state, opts) {
  opts = opts || {};
  const cfg = m.machineConfig;
  if (!cfg || !Array.isArray(cfg.items) || !cfg.items.length) return null;
  try { await ensureCatalog(); } catch (e) { return null; } // catalogue indisponible : on laisse tel quel
  const cfgMonth = cfg.tariffMonth || "";
  const curMonth = (CATALOG_META && CATALOG_META.tariffMonth) || "";
  if (!curMonth) return null; // pas d'étiquette de mois : impossible de juger de la fraîcheur
  const cfgRatesV = cfg.ratesVersion || 0;
  const curRatesV = currentDiscountRates().version || 0;
  const stale = cfgMonth !== curMonth || cfgRatesV !== curRatesV;
  if (!opts.force && !stale) return null; // déjà à jour
  const mach = (CATALOG[cfg.category] || []).find((x) => x.name === cfg.machine);
  const allItems = mach ? [...mach.engine, ...mach.accessories] : [];
  const notFound = [];
  let newTotal = 0;
  const newItems = cfg.items.map((it) => {
    const found = allItems.find((x) => x.designation === it.designation);
    if (!found) notFound.push(it.designation);
    const price = found ? found.price : it.price; // introuvable (retiré/renommé) : garde l'ancien prix, signale
    newTotal += price * it.qty;
    return { ...it, price };
  });
  newTotal = Math.round(newTotal * 100) / 100;
  if (newTotal === num(m.prixMachine) && !stale) { m.machineConfig = { ...cfg, tariffMonth: curMonth, ratesVersion: curRatesV }; return null; }

  const quotedLoyer = computeMachine(m, state).spLoyerT; // loyer déjà proposé : à préserver
  m.machineConfig = { ...cfg, items: newItems, tariffMonth: curMonth, ratesVersion: curRatesV };
  m.prixMachine = newTotal;

  if (m.margeMode === "marge") {
    const rachat = rachatMachine(m).total; // ne dépend pas du prix machine : inchangé
    const prixMachineEff = num(m.prixMachine) + num(m.derogationMikael);
    const prixComplet = prixMachineEff + num(m.livraison) + num(m.portageLivraison) + num(m.retrait) + num(m.portageRetrait) + num(m.installation);
    const financedCible = isAchat(state) ? quotedLoyer : financedFromLoyer(state, quotedLoyer);
    m.marge = financedCible - rachat - prixComplet - num(m.cadeaux);
  }
  // mode "loyer" : loyerCible inchangé -> la marge affichée se recalcule déjà
  // toute seule au prochain rendu (dérivée du prix machine, pas saisie).

  const marginNegative = computeMachine(m, state).margeFinale < 0;
  return { notFound, marginNegative };
}
/* Actualise toutes les machines d'un état (chargement d'une proposition en
   cours, ou signature) et renvoie un message à afficher, s'il y a lieu. */
async function refreshStateTariffs(state, opts) {
  const notFoundAll = [];
  let anyNegative = false, anyRefreshed = false;
  for (const m of state.machines || []) {
    const res = await refreshMachineTariff(m, state, opts);
    if (!res) continue;
    anyRefreshed = true;
    if (res.notFound.length) notFoundAll.push(...res.notFound.map((d) => `${m.proposedModel || "machine"} — ${d}`));
    if (res.marginNegative) anyNegative = true;
  }
  if (!anyRefreshed) return "";
  const msgs = [];
  if (anyNegative) msgs.push("Attention, avec l'évolution des tarifs Canon, la marge sur ce dossier est négative. Pense à actualiser le loyer proposé.");
  if (notFoundAll.length) msgs.push(`Articles introuvables dans le catalogue actuel (prix conservé, à vérifier) : ${notFoundAll.join(", ")}.`);
  return msgs.join(" ");
}
async function openConfigModal(mid) {
  try { await ensureCatalog(); }
  catch (e) { alert("Impossible de charger le catalogue Canon (assets/catalog.json)."); return; }
  const m = mById(mid); if (!m) return;
  CONFIG_MID = mid;
  const cfg = m.machineConfig;
  const defaultCat = CATALOG[DEFAULT_CFG_CATEGORY] ? DEFAULT_CFG_CATEGORY : Object.keys(CATALOG)[0] || "";
  CONFIG_DRAFT = { category: (cfg && cfg.category) || defaultCat, machine: (cfg && cfg.machine) || "", items: {} };
  if (cfg) (cfg.items || []).forEach((it) => {
    // la section (moteur/accessoire) n'est pas stockée par article : on la retrouve
    // en cherchant la désignation dans le catalogue de la machine sélectionnée.
    const cat = CATALOG[cfg.category] || [];
    const mach = cat.find((x) => x.name === cfg.machine);
    const section = mach && mach.engine.some((e) => e.designation === it.designation) ? "engine" : "accessories";
    CONFIG_DRAFT.items[configItemKey(section, it.designation)] = { designation: it.designation, price: it.price, qty: it.qty };
  });
  document.getElementById("config-modal").hidden = false;
  renderConfigBody();
}
function closeConfigModal() {
  const modal = document.getElementById("config-modal"); if (modal) modal.hidden = true;
  closeConfigInfo();
  CONFIG_MID = null; CONFIG_DRAFT = null;
}
function closeConfigInfo() {
  const popup = document.getElementById("cfg-info-popup"); if (popup) popup.hidden = true;
}
function configItemRow(section, it) {
  const key = configItemKey(section, it.designation);
  const sel = CONFIG_DRAFT.items[key];
  const checked = !!sel;
  const qty = sel ? sel.qty : 1;
  const infoBtn = it.description
    ? `<button type="button" class="cfg-info-btn" data-action="cfg-info" data-desig="${esc(it.designation)}" data-desc="${esc(it.description)}" title="Descriptif">ⓘ</button>`
    : "";
  return `<div class="cfg-item">
    <label class="cfg-check">
      <input type="checkbox" data-cfg="check" data-key="${esc(key)}" data-price="${it.price}" data-desig="${esc(it.designation)}" ${checked ? "checked" : ""}>
      <span>${esc(it.designation)}</span>
    </label>
    ${infoBtn}
    <span class="cfg-price">${eur(it.price)}</span>
    <input class="cfg-qty" type="number" min="1" step="1" data-cfg="qty" data-key="${esc(key)}" value="${qty}" ${checked ? "" : "disabled"}>
  </div>`;
}
function renderConfigBody() {
  const body = document.getElementById("config-body"); if (!body || !CONFIG_DRAFT) return;
  closeConfigInfo();
  const cats = Object.keys(CATALOG);
  const machines = CATALOG[CONFIG_DRAFT.category] || [];
  if (!CONFIG_DRAFT.machine && machines.length) {
    const def = machines.find((x) => x.name === DEFAULT_CFG_MACHINE);
    CONFIG_DRAFT.machine = (def || machines[0]).name;
  }
  const mach = machines.find((x) => x.name === CONFIG_DRAFT.machine);
  body.innerHTML = `
    <div class="card-head"><h2>Configurateur — Canon</h2>
      <button class="btn ghost small" data-action="close-config">✕ Fermer</button></div>
    <div class="grid">
      <label class="fld"><span>Gamme</span>
        <select id="cfg-cat">${cats.map((c) => `<option value="${esc(c)}" ${c === CONFIG_DRAFT.category ? "selected" : ""}>${esc(c.replace(/^OFFICE - /, ""))}</option>`).join("")}</select></label>
      <label class="fld"><span>Machine</span>
        <select id="cfg-machine">${machines.map((mm) => `<option value="${esc(mm.name)}" ${mm.name === CONFIG_DRAFT.machine ? "selected" : ""}>${esc(mm.name)}</option>`).join("")}</select></label>
    </div>
    ${mach ? `
    <div class="subgrid"><h4>Moteur / solution d'impression</h4>
      <div class="cfg-list">${mach.engine.map((it) => configItemRow("engine", it)).join("") || '<span class="muted small">Aucun article.</span>'}</div>
    </div>
    <div class="subgrid"><h4>Accessoires</h4>
      <div class="cfg-list">${mach.accessories.map((it) => configItemRow("accessories", it)).join("") || '<span class="muted small">Aucun article.</span>'}</div>
    </div>` : '<p class="muted small">Aucune machine dans cette gamme.</p>'}
    <div class="actions">
      <span class="cfg-total-sticky">Total sélection : <b id="cfg-total-val">${eur(configTotal())}</b></span>
      <button class="btn primary" data-action="apply-config">Valider → Prix machine</button>
      <button class="btn ghost" data-action="close-config">Annuler</button>
    </div>`;
}

function renderLogin() {
  document.getElementById("screen").innerHTML = `
    <section class="card login-card">
      <h2>Connexion</h2>
      <div class="grid">
        <label class="fld"><span>Identifiant</span>
          <input type="text" id="login-user" autocomplete="username"></label>
        <label class="fld"><span>Mot de passe</span>
          <input type="password" id="login-pass" autocomplete="current-password"></label>
      </div>
      <div class="actions">
        <button class="btn primary" data-action="login">Se connecter</button>
        <span id="login-msg" class="status err"></span>
      </div>
      <p class="muted small">Chaque utilisateur ne voit que ses simulations. L'administrateur gère les comptes.</p>
      ${(FIREBASE_READY && Store.mode !== "firebase")
        ? `<p class="diag">⚠️ Partage en ligne inactif — raison : <b>${esc(Store.lastError || "inconnue")}</b>. Mode local pour l'instant.</p>`
        : ""}
    </section>`;
  const pass = document.getElementById("login-pass");
  if (pass) pass.addEventListener("keydown", (e) => { if (e.key === "Enter") doLogin(); });
}

async function doLogin() {
  const u = document.getElementById("login-user").value;
  const p = document.getElementById("login-pass").value;
  const user = await tryLogin(u, p);
  if (!user) { const m = document.getElementById("login-msg"); if (m) m.textContent = "Identifiant ou mot de passe incorrect."; return; }
  await boot();
}

/* Champs SA (situation actuelle) hors services — ordre demandé. */
const SA_MAIN = [
  { k: "currentModel", label: "Machine actuelle", t: TXT, wide: true },
  { k: "loyerActuel", label: "Loyer actuel / trim (€)", t: NUM },
  { k: "assuranceActuelle", label: "Assurance / autre / trim (€)", t: NUM },
];
const SA_NB = [
  { k: "forfaitNB", label: "Forfait pages N&B engagé", t: NUM },
  { k: "depassNB", label: "Dépassement N&B (pages)", t: NUM },
  { k: "volNBreel", label: "Volume réel N&B (pages)", t: NUM },
  { k: "ccNBactuel", label: "Coût page N&B (€)", t: NUM },
];
const SA_COUL = [
  { k: "forfaitCoul", label: "Forfait pages couleur engagé", t: NUM },
  { k: "depassCoul", label: "Dépassement couleur (pages)", t: NUM },
  { k: "volCoulReel", label: "Volume réel couleur (pages)", t: NUM },
  { k: "ccCoulActuel", label: "Coût page couleur (€)", t: NUM },
];
/* Champs SP (solution proposée) — ordre de la maquette. */
const SP_MAIN = [
  { k: "proposedModel", label: "Machine proposée", t: TXT, wide: true },
  { k: "prixMachine", label: "Prix machine (€)", t: NUM },
  { k: "derogationMikael", label: "Dérogation Mikael, négatif (€)", t: NUM },
  { k: "installation", label: "Installation (€)", t: NUM },
  { k: "livraison", label: "Livraison (dont portage) (€)", t: NUM },
  { k: "retrait", label: "Retrait (dont portage) (€)", t: NUM },
];
const SP_CC = [
  { k: "ccNBpropose", label: "Coût page N&B proposé (€)", t: NUM },
  { k: "ccCoulPropose", label: "Coût page couleur proposé (€)", t: NUM },
];

/* Mode « location groupée » : champs des lignes de Location (loyer combiné
   + financement) et de Maintenance (indépendantes, une par machine). */
const LOC_SA_MAIN = [
  { k: "currentLabel", label: "Désignation (actuelle)", t: TXT, wide: true },
  { k: "loyerActuel", label: "Loyer actuel / trim (€)", t: NUM },
  { k: "assuranceActuelle", label: "Assurance / autre / trim (€)", t: NUM },
];
const LOC_SP_MAIN = [
  { k: "proposedLabel", label: "Désignation (proposée)", t: TXT, wide: true },
  { k: "prixMachine", label: "Prix machine (€)", t: NUM },
  { k: "derogationMikael", label: "Dérogation Mikael, négatif (€)", t: NUM },
  { k: "installation", label: "Installation (€)", t: NUM },
  { k: "livraison", label: "Livraison (dont portage) (€)", t: NUM },
  { k: "retrait", label: "Retrait (dont portage) (€)", t: NUM },
];
const MAINT_SA_MAIN = [{ k: "currentModel", label: "Machine actuelle", t: TXT, wide: true }];
const MAINT_SP_MAIN = [{ k: "proposedModel", label: "Machine proposée", t: TXT, wide: true }];

/* -------------------- Helpers -------------------- */
function esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
// Agrandit une zone de texte pour afficher tout son contenu sans barre de défilement.
function autoGrowTextarea(el) {
  el.style.height = "auto";
  el.style.height = el.scrollHeight + "px";
}
function mById(id) { return STATE.machines.find((m) => m.id === id); }
function locById(id) { return (STATE.locations || []).find((l) => l.id === id); }
function maintById(id) { return (STATE.maintenances || []).find((e) => e.id === id); }
function getPath(o, p) { return p.split(".").reduce((a, k) => (a ? a[k] : undefined), o); }
function setPath(o, p, v) { const a = p.split("."); const l = a.pop(); a.reduce((x, k) => x[k], o)[l] = v; }
/* Résout un chemin pointé (ex. "connectivites", ou "sa.abonnements.items")
   vers le tableau correspondant dans STATE.telephonie — utilisé par
   add-telarr/del-telarr et le scope "telarr" pour les tableaux imbriqués
   (listes libres de la SA) comme pour les tableaux de 1er niveau existants. */
function telArrByPath(path) { return path.split(".").reduce((o, k) => o && o[k], STATE.telephonie); }

/* Charge le logo client depuis un fichier, le redimensionne (max 500 px de
   large) et le stocke en data URL PNG — évite de gonfler le stockage
   (localStorage / Firestore) avec une image trop lourde. */
function loadClientLogo(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 500 / img.naturalWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      STATE.client.logo = canvas.toDataURL("image/png");
      saveState(STATE);
      renderApp();
    };
    img.onerror = () => flash("Image illisible.", true);
    img.src = reader.result;
  };
  reader.onerror = () => flash("Impossible de lire le fichier.", true);
  reader.readAsDataURL(file);
}

/* Enveloppe un champ numérique en € : retire « (€) » du libellé et affiche
   le symbole € dans la case. */
function euroWrap(inp) { return `<div class="money-wrap">${inp}<span class="euro">€</span></div>`; }
function isMoney(label) { return /\(€\)/.test(label); }
function stripEuro(label) { return label.replace(/\s*\(€\)/, "").trim(); }

/* Champ générique réutilisable pour une « entité » (machine, ligne de
   location ou ligne de maintenance) : `scope`/`idAttr` déterminent le
   data-scope/attribut d'id utilisés par les écouteurs d'événements. */
function entField(scope, idAttr, id, obj, f) {
  const val = obj[f.k];
  const money = isMoney(f.label);
  const cls = "fld" + (f.wide ? " wide" : "") + (money ? " money" : "");
  const label = money ? stripEuro(f.label) : f.label;
  if (f.t === TXT) {
    return `<label class="${cls}"><span>${label}</span>
      <input type="text" data-scope="${scope}" data-${idAttr}="${id}" data-key="${f.k}" value="${esc(val)}"></label>`;
  }
  const inp = `<input type="number" step="any" inputmode="decimal" data-scope="${scope}" data-${idAttr}="${id}" data-key="${f.k}" value="${esc(val)}">`;
  return `<label class="${cls}"><span>${label}</span>${money ? euroWrap(inp) : inp}</label>`;
}
function mField(id, f) { return entField("machine", "mid", id, mById(id), f); }
function locField(id, f) { return entField("location", "lid", id, locById(id), f); }
function maintField(id, f) { return entField("maintenance", "eid", id, maintById(id), f); }
function topField(scope, k, label, type, extra) {
  const val = getPath(STATE, `${scope}.${k}`);
  const t = type === NUM ? 'type="number" step="any" inputmode="decimal"' : (type || 'type="text"');
  return `<label class="fld${extra ? " " + extra : ""}"><span>${label}</span>
    <input ${t} data-scope="${scope}" data-key="${k}" value="${esc(val)}"></label>`;
}

/* -------------------- Rendu principal -------------------- */
function renderApp() {
  const s = STATE;
  // Dossier signé chargé, vu par un non-admin : consultation seule (voir lockEditArea()).
  const loadedSim = LOADED_SIM_ID ? loadSims().find((x) => x.id === LOADED_SIM_ID) : null;
  const readOnly = !!(loadedSim && loadedSim.sold && !ADMIN);
  document.getElementById("screen").innerHTML = `
    <section class="card saved-card">
      <div class="card-head"><h2>Simulations enregistrées
        <span class="mode-chip ${Store.mode === "firebase" ? "on" : "off"}">${Store.mode === "firebase" ? "synchronisé" : "local (ce poste)"}</span></h2>
        <div class="head-actions">
          ${(FIREBASE_READY && Store.mode !== "firebase") ? `<button class="btn ghost small" data-action="retry-firebase">↻ Reconnecter</button>` : ""}
          <button class="btn ghost small" data-action="toggle-arch">${SHOW_ARCHIVED ? "Masquer les archives" : "Voir les archives"}</button>
          <button class="btn ghost small" data-action="new-sim">＋ Nouvelle</button>
          <button class="btn" data-action="save-sim" ${readOnly ? "disabled" : ""}>💾 Enregistrer</button>
        </div>
      </div>
      ${(FIREBASE_READY && Store.mode !== "firebase")
        ? `<p class="diag">⚠️ Partage en ligne inactif — raison : <b>${esc(Store.lastError || "inconnue")}</b>. Les données restent locales à ce poste.</p>`
        : ""}
      <div class="grid">
        ${ADMIN ? `<label class="fld"><span>Commercial</span>
          <select id="saved-user-select">
            <option value="">Tous les utilisateurs</option>
            ${loadUsers().map((u) => `<option value="${u.id}" ${u.id === SAVED_USER_FILTER ? "selected" : ""}>${esc(u.name || u.username)}</option>`).join("")}
          </select></label>` : ""}
        <label class="fld"><span>Trier par</span>
          <select id="saved-sort-select">
            <option value="date" ${SAVED_SORT === "date" ? "selected" : ""}>Date (plus récent d'abord)</option>
            <option value="client" ${SAVED_SORT === "client" ? "selected" : ""}>Nom du client (A→Z)</option>
          </select></label>
        <label class="fld"><span>Statut</span>
          <select id="saved-status-select">
            <option value="" ${SAVED_STATUS_FILTER === "" ? "selected" : ""}>Tous</option>
            <option value="pending" ${SAVED_STATUS_FILTER === "pending" ? "selected" : ""}>Propositions en cours</option>
            <option value="sold" ${SAVED_STATUS_FILTER === "sold" ? "selected" : ""}>Dossiers signés</option>
          </select></label>
      </div>
      <div id="saved-list" class="saved"></div>
    </section>
    <div id="edit-area">
    ${readOnly ? `<section class="card locked-banner">🔒 Dossier signé — lecture seule. Seul l'administrateur peut modifier le contenu, l'archiver ou le repasser en proposition en cours.</section>` : ""}
    <section class="card">
      <h2>Client</h2>
      <div class="grid">
        ${topField("client", "name", "Nom du client / société", TXT)}
        ${topField("client", "contact", "Contact (ex. Monsieur Dupont)", TXT)}
        ${topField("client", "addr1", "Adresse", TXT)}
        ${topField("client", "addr2", "Code postal & ville", TXT)}
        ${topField("client", "date", "Date", 'type="date"')}
        ${topField("client", "phone", "Téléphone", TXT)}
        ${topField("client", "mobile", "Portable", TXT)}
        ${topField("client", "email", "Email", TXT)}
      </div>
      <div class="subgrid"><h4>Détails livraison</h4>
        <div class="grid">
          ${topField("client", "deliveryCode", "Code / interphone", TXT)}
          ${topField("client", "floor", "Étage", TXT)}
          <label class="fld chk"><input type="checkbox" data-scope="client" data-key="elevator" ${s.client.elevator ? "checked" : ""}>
            <span>Avec ascenseur</span></label>
        </div>
      </div>
      <div class="subgrid"><h4>Logo client <small>(inséré page 1 du PowerPoint)</small></h4>
        <div class="logo-row">
          ${s.client.logo ? `<img class="logo-preview" src="${esc(s.client.logo)}" alt="Logo client">` : ""}
          <input type="file" accept="image/png,image/jpeg" id="client-logo-input">
          ${s.client.logo ? `<button class="btn ghost small" data-action="remove-client-logo">✕ Retirer</button>` : ""}
        </div>
      </div>
    </section>

    <section class="card">
      <h2>Commercial</h2>
      <div class="grid">
        ${topField("company", "repName", "Nom (Prénom Nom)", TXT)}
        ${topField("company", "repTitle", "Fonction", TXT)}
        ${topField("company", "repPhone", "Téléphone fixe", TXT)}
        ${topField("company", "repMobile", "Portable (optionnel)", TXT)}
        <label class="fld"><span>Email ${s.company.repEmailManual ? "(manuel)" : "(auto)"}</span>
          <input type="text" id="rep-email" data-scope="company" data-key="repEmail"
            value="${esc(repEmail(s.company))}"></label>
      </div>
    </section>

    <section class="card">
      <h2>Type de simulation</h2>
      <div class="grid">
        <label class="fld"><span>Simulateur</span>
          <select data-scope="root" data-key="simMode">
            <option value="impression" ${s.simMode !== "telephonie" ? "selected" : ""}>Impression</option>
            <option value="telephonie" ${s.simMode === "telephonie" ? "selected" : ""}>Téléphonie</option>
          </select></label>
        ${s.simMode !== "telephonie" ? `
        <label class="fld"><span>Formule</span>
          <select data-scope="root" data-key="offerType">
            <option value="sasp" ${s.offerType !== "sp" ? "selected" : ""}>SA-SP (comparaison situation actuelle / proposée)</option>
            <option value="sp" ${s.offerType === "sp" ? "selected" : ""}>SP simple (proposition seule)</option>
          </select></label>
        ${s.offerType === "sp" ? `
        <label class="fld"><span>Mode</span>
          <select data-scope="root" data-key="financeMode">
            <option value="location" ${s.financeMode !== "achat" ? "selected" : ""}>Location (financement)</option>
            <option value="achat" ${s.financeMode === "achat" ? "selected" : ""}>Achat (prix direct)</option>
          </select></label>` : ""}` : ""}
      </div>
    </section>

    ${(s.simMode === "telephonie" || !isAchat(s)) ? `
    <section class="card">
      <h2>Financement</h2>
      <div class="grid">
        <label class="fld"><span>Leaser</span>
          <select data-scope="root" data-key="leaser">
            ${LEASERS.map((l) => `<option value="${l}" ${s.leaser === l ? "selected" : ""}>${l}</option>`).join("")}
          </select></label>
        <label class="fld"><span>Durée</span>
          <select data-scope="root" data-key="durationTrim">
            ${DURATIONS.map((d) => `<option value="${d.trim}" ${s.durationTrim == d.trim ? "selected" : ""}>${d.trim} trimestres (${d.mois} mois)</option>`).join("")}
          </select></label>
        <label class="fld"><span>Périodicité du financement</span>
          <select data-scope="root" data-key="periodicite">
            <option value="T" ${s.periodicite === "T" ? "selected" : ""}>Trimestrielle</option>
            <option value="M" ${s.periodicite === "M" ? "selected" : ""}>Mensuelle</option>
          </select></label>
        <label class="fld"><span>Périodicité de la proposition</span>
          <select data-scope="root" data-key="periodiciteProposition">
            <option value="T" ${s.periodiciteProposition === "T" ? "selected" : ""}>Trimestrielle</option>
            <option value="M" ${s.periodiciteProposition === "M" ? "selected" : ""}>Mensuelle</option>
          </select></label>
        <label class="fld chk"><input type="checkbox" data-scope="root" data-key="calagePayant" ${s.calagePayant ? "checked" : ""}>
          <span>Calage payant (majore le coefficient de 1,5 %)</span></label>
      </div>
      <div id="admin-panel"></div>
    </section>` : ""}

    ${s.simMode === "telephonie" ? `
    <div id="telephonie"></div>

    <section class="card results tel-card" id="tel-results"></section>

    <section class="card actions">
      <button class="btn primary" data-action="export-pptx-telephonie">⬇︎ Powerpoint Offre Télécom</button>
      <button class="btn ghost" data-action="reset">Réinitialiser</button>
      <span id="status" class="status"></span>
    </section>` : `
    <section class="card">
      <div class="card-head"><h2>Machines</h2>
        <div class="head-actions">
          ${s.offerType === "sasp" ? `<label class="fld chk"><input type="checkbox" data-scope="root" data-key="groupedMode" ${s.groupedMode ? "checked" : ""}>
            <span>Location groupée (plusieurs machines, loyers combinés)</span></label>` : ""}
          ${!s.groupedMode ? `<button class="btn" data-action="add-machine">＋ Ajouter une machine</button>` : ""}
        </div>
      </div>
      ${s.groupedMode ? `<div id="grouped"></div>` : `<div id="machines"></div>`}
    </section>

    <section class="card results" id="results"></section>

    <section class="card actions">
      <button class="btn primary" data-action="export-xlsx">⬇︎ Excel SA/SP</button>
      <button class="btn primary" data-action="export-pptx" ${s.groupedMode ? `disabled title="Pas encore disponible en mode « Location groupée »"` : ""}>⬇︎ Powerpoint Proposition commerciale</button>
      <button class="btn primary" data-action="export-pdf" ${s.groupedMode ? `disabled title="Pas encore disponible en mode « Location groupée »"` : ""}>⬇︎ PDF Descriptif</button>
      <button class="btn ghost" data-action="reset">Réinitialiser</button>
      <span id="status" class="status"></span>
    </section>`}
    </div>`;
  if (s.simMode === "telephonie") { renderTelephonie(); }
  else if (s.groupedMode) { renderGrouped(); renderGroupedResults(); }
  else { renderMachines(); renderResults(); }
  renderAdmin(); renderSaved();
  if (readOnly) lockEditArea();
}

/* Verrouille en lecture seule le formulaire d'un dossier signé consulté par
   un non-admin : désactive tous les champs et actions (contenu, ajout/
   suppression de machine, configurateur…), à l'exception des exports
   (consultation) et de « Réinitialiser » (sort simplement de la consultation). */
function lockEditArea() {
  const area = document.getElementById("edit-area"); if (!area) return;
  area.querySelectorAll("input, select, textarea, button").forEach((el) => {
    if (el.dataset.action === "export-xlsx" || el.dataset.action === "export-pptx" ||
        el.dataset.action === "export-pdf" || el.dataset.action === "reset") return;
    el.disabled = true;
  });
}

/* "savedAt" est au format jj/mm/aaaa hh:mm:ss (toLocaleString("fr-FR")) :
   non triable tel quel en texte, on le convertit en timestamp. */
function parseSavedAt(str) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(String(str || ""));
  if (!m) return 0;
  const [, d, mo, y, h, mi, se] = m;
  return new Date(+y, +mo - 1, +d, +(h || 0), +(mi || 0), +(se || 0)).getTime();
}
/* Date de création affichée (jj/mm/aaaa, sans heure) : "createdAt" (ISO) sur
   les simulations créées depuis cette fonctionnalité, sinon repli sur la
   partie date de "savedAt" (déjà au format jj/mm/aaaa) pour les anciennes. */
function creationDateDisplay(s) {
  if (s.createdAt) return dateShort(s.createdAt);
  return (s.savedAt || "").split(" ")[0];
}

function renderSaved() {
  const box = document.getElementById("saved-list"); if (!box) return;
  // Les affaires en saisie libre (ventes manuelles, affaires de portefeuille)
  // n'ont pas d'état de simulation chargeable : elles vivent dans Marges /
  // Portefeuille, pas dans cette liste de simulations.
  let list = loadSims().filter((s) => !s.manual);
  if (!ADMIN) list = list.filter((s) => s.userId === CURRENT_USER.id);
  else if (SAVED_USER_FILTER) list = list.filter((s) => s.userId === SAVED_USER_FILTER);
  if (!SHOW_ARCHIVED) list = list.filter((s) => !s.archived);
  if (SAVED_STATUS_FILTER === "pending") list = list.filter((s) => !s.sold);
  else if (SAVED_STATUS_FILTER === "sold") list = list.filter((s) => !!s.sold);
  if (SAVED_SORT === "client") {
    list.sort((a, b) => (a.clientName || a.name || "").localeCompare(b.clientName || b.name || "") ||
      parseSavedAt(b.savedAt) - parseSavedAt(a.savedAt));
  } else {
    list.sort((a, b) => parseSavedAt(b.savedAt) - parseSavedAt(a.savedAt));
  }
  if (!list.length) {
    box.innerHTML = `<span class="muted small">Aucune simulation${SHOW_ARCHIVED ? "" : " active"} enregistrée. « Enregistrer » sauvegarde la saisie en cours pour la reprendre plus tard.</span>`;
    return;
  }
  box.innerHTML = list.map((s) => {
    const owner = s.userId === CURRENT_USER.id;
    // Dossier signé : consultable par son propriétaire, mais plus modifiable
    // (contenu, statut, archivage) que par l'administrateur.
    const canModify = ADMIN || (owner && !s.sold);
    const active = s.id === LOADED_SIM_ID;
    const who = ADMIN ? `${esc(s.userName || "—")} · ` : "";
    return `<div class="sim-row${s.archived ? " arch" : ""}${active ? " active" : ""}" title="Dernière mise à jour : ${esc(s.savedAt || "")}">
      <span class="sim-name">${who}<b>${esc(s.name || s.clientName || "Sans nom")}</b>${canModify ? ` <button class="btn tiny ghost" data-action="rename-sim" data-sim="${s.id}" title="Renommer">✎</button>` : ""}${active ? ' <span class="tag active-tag">● en cours</span>' : ""}${s.archived ? ' <span class="tag">archivée</span>' : ""}${s.sold ? ' <span class="tag sold">dossier signé</span>' : ""}
        <span class="muted small">${esc(creationDateDisplay(s))}${s.sold ? " · signé le " + esc(dateShort(s.soldAt)) +
          (ADMIN ? ` <button class="btn tiny ghost" data-action="edit-sold-date" data-sim="${s.id}" title="Modifier la date de signature">✎</button>` : "") : ""}</span></span>
      <span class="sim-actions">
        <button class="btn small" data-action="load-sim" data-sim="${s.id}">Charger</button>
        ${s.sold
          ? (ADMIN ? `<button class="btn small ghost" data-action="unsell-sim" data-sim="${s.id}">↺ Repasser en proposition</button>` : "")
          : ((owner || ADMIN) ? `<button class="btn small" data-action="sell-sim" data-sim="${s.id}">✔ Dossier signé</button>` : "")}
        ${s.archived
          ? (canModify ? `<button class="btn small ghost" data-action="unarch-sim" data-sim="${s.id}">Désarchiver</button>` : "")
          : (canModify ? `<button class="btn small ghost" data-action="arch-sim" data-sim="${s.id}">Archiver</button>` : "")}
        ${ADMIN ? `<button class="btn small danger" data-action="del-sim" data-sim="${s.id}">Supprimer</button>` : ""}
      </span>
    </div>`;
  }).join("");
}

/* -------------------- Marges (cumul par utilisateur) --------------------
   Une ligne par machine des simulations marquées « dossier signé »
   (les propositions non converties ne comptent pas dans les cumuls). */
const MOIS_FR = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin",
  "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];

/* Nom raccourci pour la colonne "Commercial" du tableau des marges : prénom
   entier + initiale du nom, pour gagner de la place ("Mikael Obadia" -> "Mikael O."). */
function abbrevName(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "—";
  if (parts.length < 2) return parts[0];
  return `${parts[0]} ${parts[1][0].toUpperCase()}.`;
}

function periodKeys(iso) {
  const parts = String(iso || "").split("-").map(Number);
  const y = parts[0], mo = parts[1];
  if (!y || !mo) return null;
  const q = Math.ceil(mo / 3);
  return {
    month: `${y}-${String(mo).padStart(2, "0")}`, monthLabel: `${MOIS_FR[mo - 1]} ${y}`,
    quarter: `${y}-T${q}`, quarterLabel: `T${q} ${y}`,
    year: String(y), yearLabel: String(y),
  };
}

/* Construit une ligne de rapport par machine, pour les dossiers signés
   visibles par l'utilisateur courant (les siens, ou tous si admin). Inclut
   aussi les ventes saisies librement (s.manual === true). */
function marginRows() {
  let sims = loadSims().filter((s) => s.sold);
  if (!ADMIN) sims = sims.filter((s) => s.userId === CURRENT_USER.id);
  else if (MARGINS_USER_FILTER) sims = sims.filter((s) => s.userId === MARGINS_USER_FILTER);
  const rows = [];
  sims.forEach((s) => {
    if (s.manual) {
      rows.push({
        simId: s.id, userName: s.userName || "—", date: s.soldAt || "", manual: true,
        client: s.clientName || "—", type: s.prospect ? "Prospect" : "Client", machine: s.machine || "—",
        financed: num(s.financed), livraison: num(s.livraison),
        prixCession: num(s.prixCession), logistique: num(s.logistique),
        rachatLocation: num(s.rachatLocation), rachatMaintenance: num(s.rachatMaintenance),
        marge: num(s.marge),
      });
      return;
    }
    let st; try { st = normalizeState(JSON.parse(JSON.stringify(s.state))); } catch (e) { return; }
    // basculer le simulateur en mensuel sert le plus souvent qu'à présenter
    // l'offre au client, sans que le contrat signé soit mensuel pour autant :
    // si signé trimestriellement, on neutralise la majoration de 1,5% dans
    // le calcul de marge (sans toucher à la périodicité elle-même, qui sert
    // aussi à interpréter le loyer cible saisi).
    if (s.signedPeriodicite === "T" && st.periodicite === "M") st.noMajoration = true;
    const calc = computeAll(st);
    st.machines.forEach((m, i) => {
      const r = calc.rows[i]; if (!r) return;
      // Carte machine jamais configurée pour ce dossier (aucun modèle choisi,
      // rien financé, marge nulle) : on l'ignore, pour éviter une ligne
      // fantôme à 0 € dans les Marges (ex. une 2e carte ajoutée puis laissée
      // vide/supprimée après signature d'un dossier).
      if (!m.proposedModel && r.financed === 0 && r.margeFinale === 0) return;
      const logistiqueQuoted = num(m.installation) + num(m.livraison) + num(m.portageLivraison) + num(m.retrait) + num(m.portageRetrait);
      // Markup admin (montant financé réel, prix d'achat machine, livraison/
      // retrait et installation réels) : jamais appliqué pour un non-admin,
      // qui doit toujours voir exactement la marge saisie dans le simulateur.
      const ov = (s.realOverrides && s.realOverrides[i]) || {};
      const has = (k) => ov[k] !== undefined && ov[k] !== "" && ov[k] !== null;
      const hasOverride = REAL_MARGIN_FIELDS.some(([k]) => has(k));
      const livraisonRetraitQuoted = num(m.livraison) + num(m.portageLivraison) + num(m.retrait) + num(m.portageRetrait);
      const financedReal = has("financedReal") ? num(ov.financedReal) : r.financed;
      // Défaut non saisi : prix réel = prix public x taux RÉEL (pas le taux
      // commercial), si la machine a été configurée via le configurateur —
      // sinon (prix saisi à la main) on retombe sur le prix du simulateur.
      const prixMachineRealAuto = realPriceForMachineConfig(m.machineConfig);
      const prixCessionReal = has("prixMachineReal") ? num(ov.prixMachineReal)
        : (prixMachineRealAuto != null ? prixMachineRealAuto : r.prixMachineEff);
      const logistiqueReal = (has("livraisonReal") ? num(ov.livraisonReal) : livraisonRetraitQuoted)
        + (has("installationReal") ? num(ov.installationReal) : num(m.installation));
      const rachatLocationReal = has("rachatLocationReal") ? num(ov.rachatLocationReal) : r.rachatLocation;
      const rachatMaintenanceReal = has("rachatMaintenanceReal") ? num(ov.rachatMaintenanceReal) : r.rachatMaintenance;
      const fraisLivraisonReal = has("fraisLivraisonReal") ? num(ov.fraisLivraisonReal) : r.fraisLivraisonFacturer;
      const margeReal = financedReal - rachatLocationReal - rachatMaintenanceReal - prixCessionReal - logistiqueReal - r.cadeaux + fraisLivraisonReal;
      const useReal = ADMIN && MARGINS_VIEW === "real";
      // Montant financé corrigé côté « vue Simulateur » (visible par tous, y compris le
      // commercial) : trop complexe à reconvertir en marge/loyer dans la simulation elle-
      // même (le montant financé est dérivé, pas un champ brut) — affiché ici tel quel,
      // avec la marge recalculée en conséquence pour rester cohérent.
      const qov = (s.quotedOverrides && s.quotedOverrides[i]) || {};
      const hasQuotedOverride = qov.financedQuoted !== undefined && qov.financedQuoted !== "" && qov.financedQuoted !== null;
      const financedQuoted = hasQuotedOverride ? num(qov.financedQuoted) : r.financed;
      const margeQuoted = hasQuotedOverride
        ? financedQuoted - r.rachatLocation - r.rachatMaintenance - r.prixMachineEff - logistiqueQuoted - r.cadeaux + r.fraisLivraisonFacturer
        : r.margeFinale;
      const hasRachatOverride = (m.rachatLocationOverride !== "" && m.rachatLocationOverride != null)
        || (m.rachatMaintenanceOverride !== "" && m.rachatMaintenanceOverride != null);
      rows.push({
        simId: s.id, mIdx: i, userName: s.userName || "—", date: s.soldAt || st.client.date || "", manual: false,
        client: st.client.name || s.clientName || "—",
        type: m.prospect ? "Prospect" : "Client",
        machine: m.proposedModel || "—",
        financed: useReal ? financedReal : financedQuoted, livraison: useReal ? fraisLivraisonReal : r.fraisLivraisonFacturer,
        prixCession: useReal ? prixCessionReal : r.prixMachineEff, logistique: useReal ? logistiqueReal : logistiqueQuoted,
        rachatLocation: useReal ? rachatLocationReal : r.rachatLocation,
        rachatMaintenance: useReal ? rachatMaintenanceReal : r.rachatMaintenance,
        marge: useReal ? margeReal : margeQuoted,
        hasOverride, hasQuotedOverride: hasQuotedOverride || hasRachatOverride,
      });
    });
  });
  rows.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  return rows;
}

const MARGIN_COLS = [
  ["financed", "Montant financé"], ["livraison", "Frais livraison"],
  ["prixCession", "Prix de cession"], ["logistique", "Livraison installation"],
  ["rachatLocation", "Rachat location"], ["rachatMaintenance", "Rachat maintenance"], ["marge", "Marge"],
];

function sumRows(rows) {
  const out = { count: rows.length };
  MARGIN_COLS.forEach(([k]) => { out[k] = rows.reduce((a, r) => a + r[k], 0); });
  return out;
}
function rowsInPeriod(rows, kind, key) {
  return rows.filter((r) => { const pk = periodKeys(r.date); return pk && pk[kind] === key; });
}
/* Tableau à une seule ligne (le total de la période) : le titre porte déjà
   la période, inutile de la répéter dans une colonne. */
function periodTotalTable(title, totals) {
  return `<section class="card">
    <h2>${esc(title)}</h2>
    <div class="table-wrap"><table class="margins-table">
      <thead><tr><th>Ventes</th>${MARGIN_COLS.map(([, l]) => `<th>${l}</th>`).join("")}</tr></thead>
      <tbody><tr><td>${totals.count}</td>${MARGIN_COLS.map(([k]) => `<td>${eur(totals[k])}</td>`).join("")}</tr></tbody>
    </table></div>
  </section>`;
}

/* La marge n'est pas saisie : elle se déduit des autres montants, avec la
   même formule que pour une simulation complète (financé - rachats - prix
   de cession - coûts logistiques + frais de livraison facturés). */
const MANUAL_MARGIN_INPUT_COLS = MARGIN_COLS.filter(([k]) => k !== "marge");
function computeManualMarge(v) {
  return num(v.financed) - num(v.rachatLocation) - num(v.rachatMaintenance) - num(v.prixCession) - num(v.logistique) + num(v.livraison);
}
function manualMarginFieldsFromDom() {
  const v = {};
  MANUAL_MARGIN_INPUT_COLS.forEach(([k]) => { const el = document.getElementById("ms-" + k); v[k] = el ? el.value : 0; });
  return v;
}

/* Formulaire de saisie libre ; `sale` fourni = modification d'une vente
   manuelle existante (préremplie), sinon nouvelle vente. Le champ
   "Commercial" (réservé admin) permet de rattraper une ancienne vente
   d'un autre utilisateur que soi-même — par défaut, l'utilisateur
   actuellement filtré dans l'onglet Marges, sinon soi-même. */
function manualSaleForm(sale) {
  const editing = !!sale;
  const val = (k) => editing ? num(sale[k]) : 0;
  const initialMarge = editing ? computeManualMarge(sale) : 0;
  const defaultUserId = editing ? sale.userId : (MARGINS_USER_FILTER || CURRENT_USER.id);
  const userSelect = ADMIN ? `
      <label class="fld"><span>Commercial</span>
        <select id="ms-user">
          ${loadUsers().map((u) => `<option value="${u.id}" ${u.id === defaultUserId ? "selected" : ""}>${esc(u.name || u.username)}</option>`).join("")}
        </select></label>` : "";
  return `<div class="subgrid"><h4>${editing ? "Modifier la vente en saisie libre" : "Nouvelle vente en saisie libre"}</h4>
    <p class="hint">À utiliser si un dossier a été signé sans passer par une proposition du simulateur,
      ou pour rattraper une vente d'un mois déjà écoulé.</p>
    <div class="grid">
      ${userSelect}
      <label class="fld"><span>Date de la vente</span><input type="date" id="ms-date" value="${esc(editing ? sale.soldAt : todayISO())}"></label>
      <label class="fld"><span>Client</span><input type="text" id="ms-client" placeholder="Nom du client" value="${esc(editing ? sale.clientName : "")}"></label>
      <label class="fld"><span>Type</span><select id="ms-type">
        <option value="client" ${!(editing && sale.prospect) ? "selected" : ""}>Client</option>
        <option value="prospect" ${editing && sale.prospect ? "selected" : ""}>Prospect</option>
      </select></label>
      <label class="fld"><span>Machine</span><input type="text" id="ms-machine" placeholder="Référence machine" value="${esc(editing ? sale.machine : "")}"></label>
    </div>
    <div class="grid">
      ${MANUAL_MARGIN_INPUT_COLS.map(([k, l]) => `<label class="fld money"><span>${l}</span>${euroWrap(`<input type="number" step="any" inputmode="decimal" id="ms-${k}" value="${val(k)}">`)}</label>`).join("")}
      <label class="fld"><span>Marge <small>(calculée automatiquement)</small></span><b id="ms-marge-preview" class="computed-value">${eur(initialMarge)}</b></label>
    </div>
    <div class="actions">
      <button class="btn primary small" data-action="save-manual-sale" data-sim="${editing ? sale.id : ""}">Enregistrer la vente</button>
      <button class="btn ghost small" data-action="cancel-manual-sale">Annuler</button>
    </div>
  </div>`;
}

/* Champs de markup admin (réalité vs vue commercial) : chacun remplace un
   montant du simulateur dans le calcul de la marge réelle, vide = on
   reprend la valeur du simulateur telle quelle. Jamais visible ni appliqué
   pour un non-admin. */
const REAL_MARGIN_FIELDS = [
  ["financedReal", "Montant financé réel (leasing)"],
  ["fraisLivraisonReal", "Frais de livraison facturés réels"],
  ["prixMachineReal", "Prix d'achat machine réel"],
  ["livraisonReal", "Livraison / retrait réels"],
  ["installationReal", "Installation réelle"],
  ["rachatLocationReal", "Rachat location réel"],
  ["rachatMaintenanceReal", "Rachat maintenance réel"],
];
/* Formulaire de saisie de la marge réelle d'une machine d'un dossier signé
   (admin uniquement). `sim` = simulation enregistrée, `mIdx` = index de la
   machine dans sim.state.machines. */
function realMarginForm(sim, mIdx) {
  let st; try { st = normalizeState(JSON.parse(JSON.stringify(sim.state))); } catch (e) { return ""; }
  const m = st.machines[mIdx]; if (!m) return "";
  if (sim.signedPeriodicite === "T" && st.periodicite === "M") st.noMajoration = true;
  const r = computeAll(st).rows[mIdx]; if (!r) return "";
  const livraisonRetraitQuoted = num(m.livraison) + num(m.portageLivraison) + num(m.retrait) + num(m.portageRetrait);
  // Défaut du prix d'achat machine réel : prix public x taux RÉEL (Administration),
  // si la machine a été configurée via le configurateur — sinon prix du simulateur.
  const prixMachineRealAuto = realPriceForMachineConfig(m.machineConfig);
  const quotedFor = {
    financedReal: r.financed, fraisLivraisonReal: r.fraisLivraisonFacturer,
    prixMachineReal: prixMachineRealAuto != null ? prixMachineRealAuto : r.prixMachineEff,
    livraisonReal: livraisonRetraitQuoted, installationReal: num(m.installation),
    rachatLocationReal: r.rachatLocation, rachatMaintenanceReal: r.rachatMaintenance,
  };
  const hintLabel = (k) => (k === "prixMachineReal" && prixMachineRealAuto != null) ? "taux réel" : "simulateur";
  const ov = (sim.realOverrides && sim.realOverrides[mIdx]) || {};
  return `<div class="subgrid"><h4>Marge réelle — ${esc(m.proposedModel || "machine")} (${esc(st.client.name || sim.clientName || "—")})</h4>
    <p class="hint">Laisse un champ vide pour reprendre la valeur du simulateur (ou, pour le prix machine, le
      taux réel réglé dans l'onglet Administration si la machine vient du configurateur). Ces montants et la
      marge réelle qui en découle ne sont jamais visibles par les autres utilisateurs, qui continuent de voir
      la marge telle qu'ils l'ont saisie.</p>
    <div class="grid">
      ${REAL_MARGIN_FIELDS.map(([k, l]) => `<label class="fld money"><span>${l} <small>(${hintLabel(k)} : ${eur(quotedFor[k])})</small></span>${euroWrap(`<input type="number" step="any" inputmode="decimal" id="rm-${k}" value="${esc(ov[k] !== undefined ? ov[k] : "")}" placeholder="${eur(quotedFor[k])}">`)}</label>`).join("")}
    </div>
    <div class="actions">
      <button class="btn primary small" data-action="save-real-margin" data-sim="${sim.id}" data-midx="${mIdx}">Enregistrer</button>
      <button class="btn ghost small" data-action="clear-real-margin" data-sim="${sim.id}" data-midx="${mIdx}">Effacer le markup</button>
      <button class="btn ghost small" data-action="cancel-real-margin">Annuler</button>
    </div>
  </div>`;
}

/* Correction du rachat et/ou du montant financé, visible directement dans l'onglet
   Marges — vue Simulateur (celle que voit le commercial, pas seulement l'admin en
   vue Réalité). Le rachat est écrit directement dans le simulateur (sim.state) :
   la correction s'applique alors partout (carte machine, exports, marges), le
   dossier lui-même est corrigé. Le montant financé, lui, est un montant dérivé
   (de la marge ou du loyer cible) — trop complexe à reconvertir en un champ saisi
   dans la simulation : la correction n'est donc stockée qu'en marge de la
   simulation (sim.quotedOverrides) et s'affiche uniquement dans ce tableau de
   Marges, avec la marge recalculée en conséquence pour rester cohérente. */
function quotedCorrectionForm(sim, mIdx) {
  let st; try { st = normalizeState(JSON.parse(JSON.stringify(sim.state))); } catch (e) { return ""; }
  const m = st.machines[mIdx]; if (!m) return "";
  if (sim.signedPeriodicite === "T" && st.periodicite === "M") st.noMajoration = true;
  const r = computeAll(st).rows[mIdx]; if (!r) return "";
  const hasLoc = m.rachatLocationOverride !== "" && m.rachatLocationOverride != null;
  const hasMaint = m.rachatMaintenanceOverride !== "" && m.rachatMaintenanceOverride != null;
  const qov = (sim.quotedOverrides && sim.quotedOverrides[mIdx]) || {};
  const hasFinanced = qov.financedQuoted !== undefined && qov.financedQuoted !== "" && qov.financedQuoted !== null;
  return `<div class="subgrid"><h4>Corriger le rachat / le montant financé — ${esc(m.proposedModel || "machine")} (${esc(st.client.name || sim.clientName || "—")})</h4>
    <p class="hint">Rachat location/maintenance : remplace le calcul automatique directement dans ce dossier (visible
      par tous, dans la carte machine, les exports et les marges). Montant financé : affiché uniquement ici, dans
      les Marges — n'est pas réécrit dans le simulateur (marge/loyer cible y restent inchangés).
      Laisse un champ vide pour revenir au calcul automatique.</p>
    <div class="grid">
      <label class="fld money"><span>Rachat location <small>(calculé : ${eur(r.rachatLocation)})</small></span>
        ${euroWrap(`<input type="number" step="any" inputmode="decimal" id="qr-rachatLocationOverride" value="${esc(hasLoc ? m.rachatLocationOverride : "")}" placeholder="${eur(r.rachatLocation)}">`)}</label>
      <label class="fld money"><span>Rachat maintenance <small>(calculé : ${eur(r.rachatMaintenance)})</small></span>
        ${euroWrap(`<input type="number" step="any" inputmode="decimal" id="qr-rachatMaintenanceOverride" value="${esc(hasMaint ? m.rachatMaintenanceOverride : "")}" placeholder="${eur(r.rachatMaintenance)}">`)}</label>
      <label class="fld money"><span>Montant financé <small>(calculé : ${eur(r.financed)})</small></span>
        ${euroWrap(`<input type="number" step="any" inputmode="decimal" id="qr-financedQuoted" value="${esc(hasFinanced ? qov.financedQuoted : "")}" placeholder="${eur(r.financed)}">`)}</label>
    </div>
    <div class="actions">
      <button class="btn primary small" data-action="save-quoted-rachat" data-sim="${sim.id}" data-midx="${mIdx}">Enregistrer</button>
      <button class="btn ghost small" data-action="clear-quoted-rachat" data-sim="${sim.id}" data-midx="${mIdx}">Revenir au calcul automatique</button>
      <button class="btn ghost small" data-action="cancel-quoted-rachat">Annuler</button>
    </div>
  </div>`;
}

function renderMargins() {
  const rows = marginRows();
  const userOptions = ADMIN
    ? `<label class="fld"><span>Utilisateur</span>
        <select id="margins-user-select">
          <option value="">Tous les utilisateurs</option>
          ${loadUsers().map((u) => `<option value="${u.id}" ${u.id === MARGINS_USER_FILTER ? "selected" : ""}>${esc(u.name || u.username)}</option>`).join("")}
        </select></label>`
    : "";
  // vue admin : marges réelles (avec markup) ou vue commercial (comme le
  // simulateur, ce que les autres utilisateurs voient toujours).
  const viewOptions = ADMIN
    ? `<label class="fld"><span>Vue</span>
        <select id="margins-view-select">
          <option value="quoted" ${MARGINS_VIEW === "quoted" ? "selected" : ""}>Simulateur</option>
          <option value="real" ${MARGINS_VIEW === "real" ? "selected" : ""}>Réalité</option>
        </select></label>`
    : "";

  // mois consulté : celui sélectionné, sinon le mois en cours par défaut.
  // Pour un commercial, ses propres ventes ; pour l'admin, celles de
  // l'utilisateur sélectionné (ou de tous par défaut).
  const now = new Date();
  const curMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const curMonth = periodKeys((MARGINS_MONTH || curMonthKey) + "-01");
  const monthRows = rowsInPeriod(rows, "month", curMonth.month);
  // cumul « à date » : les ventes du trimestre/de l'année jusqu'au mois
  // consulté inclus (pas les mois suivants, même si le trimestre/l'année
  // en contient déjà) — reproduit le total tel qu'il était à cette période.
  const quarterRows = rows.filter((r) => { const pk = periodKeys(r.date); return pk && pk.quarter === curMonth.quarter && pk.month <= curMonth.month; });
  const yearRows = rows.filter((r) => { const pk = periodKeys(r.date); return pk && pk.year === curMonth.year && pk.month <= curMonth.month; });
  const monthTotals = sumRows(monthRows);
  const hasManual = monthRows.some((r) => r.manual);
  const scopeLabel = ADMIN
    ? (MARGINS_USER_FILTER ? (loadUsers().find((u) => u.id === MARGINS_USER_FILTER) || {}).name || "" : "tous les utilisateurs")
    : "";

  // mois disponibles dans le sélecteur : toute l'année civile en cours et
  // toute l'année civile précédente (même sans vente), plus tout mois plus
  // ancien qui contiendrait déjà une vente — triés du plus récent au plus
  // ancien.
  const monthKeySet = new Set();
  [now.getFullYear(), now.getFullYear() - 1].forEach((y) => {
    for (let mo = 1; mo <= 12; mo++) monthKeySet.add(`${y}-${String(mo).padStart(2, "0")}`);
  });
  rows.forEach((r) => { const pk = periodKeys(r.date); if (pk) monthKeySet.add(pk.month); });
  const monthKeys = [...monthKeySet].sort((a, b) => b.localeCompare(a));
  const monthSelectOptions = `<label class="fld"><span>Mois consulté</span>
    <select id="margins-month-select">
      ${monthKeys.map((mk) => `<option value="${mk}" ${mk === curMonth.month ? "selected" : ""}>${esc(periodKeys(mk + "-01").monthLabel)}${mk === curMonthKey ? " (en cours)" : ""}</option>`).join("")}
    </select></label>`;

  document.getElementById("screen").innerHTML = `
    <section class="card">
      <div class="card-head"><h2>Marges — dossiers signés</h2>
        <button class="btn ghost small" data-action="close-margins">← Retour au simulateur</button></div>
      <p class="muted small">Seules les simulations marquées « dossier signé » comptent dans ces cumuls —
        une proposition non convertie ne fausse pas les totaux.</p>
      <div class="grid">${userOptions}${viewOptions}${monthSelectOptions}</div>
      <div class="month-margin-tile">
        <span>Marge de ${esc(curMonth.monthLabel)}${scopeLabel ? " — " + esc(scopeLabel) : ""}${ADMIN ? (MARGINS_VIEW === "real" ? " · réalité" : " · simulateur") : ""}</span>
        <b>${eur(monthTotals.marge, 0)}</b>
      </div>
      <div class="subgrid actions">
        ${MANUAL_SALE_OPEN
          ? ""
          : `<button class="btn ghost small" data-action="open-manual-sale">＋ Ajouter une vente en saisie libre</button>`}
      </div>
      ${MANUAL_SALE_OPEN ? manualSaleForm(MANUAL_SALE_EDIT_ID ? loadSims().find((s) => s.id === MANUAL_SALE_EDIT_ID) : null) : ""}
      ${(() => {
        if (!REAL_EDIT_KEY || !ADMIN) return "";
        const [rSimId, rmIdxStr] = REAL_EDIT_KEY.split("::");
        const rSim = loadSims().find((x) => x.id === rSimId);
        return rSim ? realMarginForm(rSim, +rmIdxStr) : "";
      })()}
      ${(() => {
        if (!QUOTED_EDIT_KEY || !ADMIN) return "";
        const [qSimId, qmIdxStr] = QUOTED_EDIT_KEY.split("::");
        const qSim = loadSims().find((x) => x.id === qSimId);
        return qSim ? quotedCorrectionForm(qSim, +qmIdxStr) : "";
      })()}
      ${rows.length ? "" : '<p class="muted">Aucun dossier signé enregistré pour l\'instant.</p>'}
    </section>
    ${rows.length ? `
    <section class="card">
      <h2>${esc(curMonth.monthLabel)}</h2>
      ${monthRows.length ? `<div class="table-wrap"><table class="margins-table">
        <thead><tr>${ADMIN ? "<th>Commercial</th>" : ""}<th>Client</th><th>Type</th><th>Machine</th>
          ${MARGIN_COLS.map(([, l]) => `<th>${l}</th>`).join("")}${(hasManual || ADMIN) ? "<th></th>" : ""}</tr></thead>
        <tbody>${monthRows.map((r) => `<tr>
          ${ADMIN ? `<td>${esc(abbrevName(r.userName))}</td>` : ""}
          <td>${esc(r.client)}</td><td title="${esc(r.type)}">${r.type === "Prospect" ? "P" : "C"}</td><td>${esc(r.machine)}${r.manual ? ' <span class="tag">manuel</span>' : ""}${(r.hasOverride && ADMIN && MARGINS_VIEW === "real") ? ' <span class="tag real-tag" title="Markup réel saisi">réel</span>' : ""}${(r.hasQuotedOverride && (!ADMIN || MARGINS_VIEW !== "real")) ? ' <span class="tag real-tag" title="Rachat et/ou montant financé corrigés">corrigé</span>' : ""}</td>
          ${MARGIN_COLS.map(([k]) => `<td>${eur(r[k])}</td>`).join("")}
          ${(hasManual || ADMIN) ? `<td>${r.manual
            ? `<button class="btn ghost small" data-action="edit-manual-sale" data-sim="${r.simId}">✎</button> <button class="btn ghost small" data-action="del-manual-sale" data-sim="${r.simId}">✕</button>`
            : (!ADMIN ? "" : (MARGINS_VIEW === "real"
                ? `<button class="btn ghost small" data-action="edit-real-margin" data-sim="${r.simId}" data-midx="${r.mIdx}" title="Saisir la marge réelle">✎ réel</button>`
                : `<button class="btn ghost small" data-action="edit-quoted-rachat" data-sim="${r.simId}" data-midx="${r.mIdx}" title="Corriger le rachat ou le montant financé">✎ corriger</button>`))}</td>` : ""}
        </tr>`).join("")}
        <tr class="total-row"><td><b>Total</b></td>${ADMIN ? "<td></td>" : ""}<td></td><td>${monthTotals.count} vente${monthTotals.count > 1 ? "s" : ""}</td>
          ${MARGIN_COLS.map(([k]) => `<td><b>${eur(monthTotals[k])}</b></td>`).join("")}${(hasManual || ADMIN) ? "<td></td>" : ""}
        </tr></tbody>
      </table></div>` : '<p class="muted small">Aucune vente ce mois-ci.</p>'}
    </section>
    ${periodTotalTable("Cumul trimestre", sumRows(quarterRows))}
    ${periodTotalTable("Cumul année", sumRows(yearRows))}` : ""}`;
}

/* -------------------- Portefeuille (propositions en cours) --------------------
   Une ligne par proposition active (ni signée, ni archivée) visible par
   l'utilisateur courant (les siennes, ou toutes si admin). Toutes les
   propositions d'un même client (même raison sociale) sont regroupées à la
   suite les unes des autres — qu'elles se distinguent par un nom se terminant
   en « v2 », « 2 », un matériel différent ou autre chose — et seule la plus
   récemment enregistrée est cochée par défaut. Inclut aussi les affaires
   saisies librement (s.manual === true, s.sold === false). */
/* Clé de regroupement par client : nom normalisé (espaces + casse) pour que de
   petites variations de saisie ("Fenwick SARL" / "fenwick sarl ") ne cassent
   pas le regroupement. */
function portfolioGroupKey(name) {
  return String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
}
function portfolioRows() {
  let sims = loadSims().filter((s) => !s.sold && !s.archived);
  if (!ADMIN) sims = sims.filter((s) => s.userId === CURRENT_USER.id);
  else if (PORTFOLIO_USER_FILTER) sims = sims.filter((s) => s.userId === PORTFOLIO_USER_FILTER);

  const rows = sims.map((s) => {
    if (s.manual) {
      return {
        simId: s.id, manual: true, userName: s.userName || "—",
        raisonSociale: s.clientName || "—", versionSuffix: "",
        contact: s.contactName || "", phone: s.phone || "",
        proposalDate: s.proposalDate || "", machine: s.machine || "—",
        financed: num(s.financed), marge: num(s.marge),
        estSignMonth: s.estSignMonth || "M", comment: s.portfolioComment || "",
        checkedRaw: s.portfolioChecked, baseKey: s.userId + "::" + portfolioGroupKey(s.clientName || s.id),
        ts: parseSavedAt(s.savedAt),
      };
    }
    let st; try { st = normalizeState(JSON.parse(JSON.stringify(s.state))); } catch (e) { return null; }
    let financed = 0, marge = 0, machineLabel = "—";
    if (st.simMode === "telephonie") {
      const r = computeTelephonie(st);
      financed = r.financed; marge = r.marge;
      machineLabel = "Téléphonie — " + (st.telephonie.systeme === "trunk" ? "Trunk (sans appli)" : "Centrex (avec appli)");
    } else {
      const calc = computeAll(st);
      financed = calc.rows.reduce((a, r) => a + r.financed, 0);
      marge = calc.rows.reduce((a, r) => a + r.margeFinale, 0);
      machineLabel = st.machines.map((m) => m.proposedModel).filter(Boolean).join(", ") || "—";
    }
    const verMatch = /\sv(\d+)$/i.exec(s.name || "");
    const versionNum = verMatch ? parseInt(verMatch[1], 10) : 1;
    const raisonSociale = st.client.name || s.clientName || "—";
    return {
      simId: s.id, manual: false, userName: s.userName || "—",
      raisonSociale,
      versionSuffix: verMatch ? `v${versionNum}` : "",
      contact: st.client.contact || "", phone: st.client.phone || "",
      // Le libellé est recalculé depuis la proposition, mais modifiable ponctuellement dans le
      // portefeuille (ex: préciser/raccourcir) sans toucher au matériel réellement saisi dans la simulation.
      proposalDate: st.client.date || "", machine: s.machineOverride || machineLabel,
      financed, marge,
      estSignMonth: s.estSignMonth || "M", comment: s.portfolioComment || "",
      checkedRaw: s.portfolioChecked, baseKey: s.userId + "::" + portfolioGroupKey(raisonSociale), versionNum,
      ts: parseSavedAt(s.savedAt),
    };
  }).filter(Boolean);

  // Regroupe toutes les propositions d'un même client à la suite, quelle que soit la façon dont
  // elles se distinguent (nom se terminant par "v1"/"V2", par "1"/"2", matériel différent d'une
  // simulation à l'autre…) : seul le client (raison sociale) compte pour le regroupement. Par
  // défaut, seule la plus récemment enregistrée du groupe est cochée (pour ne pas compter 2 fois
  // la même affaire dans les totaux) — sauf si le commercial a explicitement coché/décoché une
  // ligne, ce choix est alors mémorisé et prime sur ce comportement par défaut.
  const groups = {};
  rows.forEach((r) => { (groups[r.baseKey] = groups[r.baseKey] || []).push(r); });
  const groupList = Object.values(groups).map((g) => {
    g.sort((a, b) => a.ts - b.ts);
    const maxTs = Math.max(...g.map((r) => r.ts));
    g.forEach((r) => { r.checked = r.checkedRaw !== undefined ? !!r.checkedRaw : r.ts === maxTs; });
    // Date d'entrée représentative du groupe : la plus récente des versions (dates ISO -> tri alphabétique = chronologique).
    const dates = g.map((r) => r.proposalDate).filter(Boolean).sort();
    return { g, entryDate: dates.length ? dates[dates.length - 1] : "" };
  });
  // Classement par date d'entrée (la plus ancienne en premier) ; les propositions sans date figurent en dernier.
  groupList.sort((a, b) => {
    if (!a.entryDate && !b.entryDate) return 0;
    if (!a.entryDate) return 1;
    if (!b.entryDate) return -1;
    return a.entryDate.localeCompare(b.entryDate);
  });
  const sorted = [];
  groupList.forEach(({ g }) => sorted.push(...g));
  return sorted;
}

const PORTFOLIO_MONTH_LABELS = { "M": "M", "M+1": "M+1", "M+2": "M+2" };
/* Formulaire d'affaire en saisie libre (ne passe pas par le simulateur) ;
   `deal` fourni = modification d'une affaire existante (préremplie). */
function manualDealForm(deal) {
  const editing = !!deal;
  const v = (k, d) => (editing && deal[k] !== undefined && deal[k] !== null && deal[k] !== "") ? deal[k] : (d !== undefined ? d : "");
  return `<div class="subgrid"><h4>${editing ? "Modifier l'affaire en saisie libre" : "Nouvelle affaire en saisie libre"}</h4>
    <p class="hint">À utiliser pour suivre dans le portefeuille une affaire qui n'est pas passée par une proposition du simulateur.</p>
    <div class="grid">
      <label class="fld"><span>Raison sociale</span><input type="text" id="md-clientName" value="${esc(v("clientName"))}"></label>
      <label class="fld"><span>Nom du contact</span><input type="text" id="md-contactName" value="${esc(v("contactName"))}"></label>
      <label class="fld"><span>Téléphone</span><input type="text" id="md-phone" value="${esc(v("phone"))}"></label>
      <label class="fld"><span>Date de proposition</span><input type="date" id="md-proposalDate" value="${esc(v("proposalDate", todayISO()))}"></label>
      <label class="fld wide"><span>Matériel proposé</span><input type="text" id="md-machine" value="${esc(v("machine"))}"></label>
      <label class="fld money"><span>CA (montant financé)</span>${euroWrap(`<input type="number" step="any" inputmode="decimal" id="md-financed" value="${esc(v("financed", 0))}">`)}</label>
      <label class="fld money"><span>Marge</span>${euroWrap(`<input type="number" step="any" inputmode="decimal" id="md-marge" value="${esc(v("marge", 0))}">`)}</label>
      <label class="fld"><span>Date de signature estimée</span>
        <select id="md-estSignMonth">
          ${Object.keys(PORTFOLIO_MONTH_LABELS).map((k) => `<option value="${k}" ${v("estSignMonth", "M") === k ? "selected" : ""}>${PORTFOLIO_MONTH_LABELS[k]}</option>`).join("")}
        </select></label>
      <label class="fld wide"><span>Commentaire</span><input type="text" id="md-comment" value="${esc(v("portfolioComment"))}"></label>
    </div>
    <div class="actions">
      <button class="btn primary small" data-action="save-manual-deal" data-sim="${editing ? deal.id : ""}">Enregistrer l'affaire</button>
      <button class="btn ghost small" data-action="cancel-manual-deal">Annuler</button>
    </div>
  </div>`;
}

function renderPortfolio() {
  const allRows = portfolioRows();
  const rows = PORTFOLIO_MONTH_FILTER ? allRows.filter((r) => r.estSignMonth === PORTFOLIO_MONTH_FILTER) : allRows;
  const checkedRows = rows.filter((r) => r.checked);
  const totalCA = checkedRows.reduce((a, r) => a + r.financed, 0);
  const totalMarge = checkedRows.reduce((a, r) => a + r.marge, 0);

  const userOptions = ADMIN
    ? `<label class="fld"><span>Utilisateur</span>
        <select id="portfolio-user-select">
          <option value="">Tous les utilisateurs</option>
          ${loadUsers().map((u) => `<option value="${u.id}" ${u.id === PORTFOLIO_USER_FILTER ? "selected" : ""}>${esc(u.name || u.username)}</option>`).join("")}
        </select></label>`
    : "";
  const monthOptions = `<label class="fld"><span>Signature estimée</span>
    <select id="portfolio-month-select">
      <option value="" ${PORTFOLIO_MONTH_FILTER === "" ? "selected" : ""}>Tous</option>
      ${Object.keys(PORTFOLIO_MONTH_LABELS).map((k) => `<option value="${k}" ${PORTFOLIO_MONTH_FILTER === k ? "selected" : ""}>${PORTFOLIO_MONTH_LABELS[k]}</option>`).join("")}
    </select></label>`;

  document.getElementById("screen").innerHTML = `
    <section class="card">
      <div class="card-head"><h2>Portefeuille — propositions en cours</h2>
        <button class="btn ghost small" data-action="close-portfolio">← Retour au simulateur</button></div>
      <p class="muted small">Seules les propositions non signées et non archivées apparaissent ici — une fois
        un dossier signé, il bascule dans l'onglet Marges et disparaît du portefeuille.</p>
      <div class="grid">${userOptions}${monthOptions}</div>
      <div class="grid portfolio-totals">
        <div class="month-margin-tile"><span>CA total <small>(lignes cochées)</small></span><b>${eur(totalCA, 0)}</b></div>
        <div class="month-margin-tile"><span>Marge totale <small>(lignes cochées)</small></span><b>${eur(totalMarge, 0)}</b></div>
      </div>
      <div class="subgrid actions">
        ${MANUAL_DEAL_OPEN ? "" : `<button class="btn ghost small" data-action="open-manual-deal">＋ Ajouter une affaire en saisie libre</button>`}
      </div>
      ${MANUAL_DEAL_OPEN ? manualDealForm(MANUAL_DEAL_EDIT_ID ? loadSims().find((s) => s.id === MANUAL_DEAL_EDIT_ID) : null) : ""}
      ${rows.length ? "" : '<p class="muted">Aucune proposition en cours pour l\'instant.</p>'}
    </section>
    ${rows.length ? `
    <section class="card">
      <div class="table-wrap"><table class="margins-table portfolio-table">
        <thead><tr><th class="col-check"></th><th class="col-raison">Raison sociale</th><th class="col-contact">Contact</th><th class="col-phone">Téléphone</th>
          <th class="col-date">Entrée</th><th class="col-machine" title="Matériel proposé">${esc(PORTFOLIO_MACHINE_LABEL)} <button class="btn tiny ghost" data-action="rename-machine-col" title="Renommer cette colonne">✎</button></th><th class="col-ca">CA</th><th class="col-marge">Marge</th><th class="col-signature">Signature</th><th class="col-comment">Commentaire</th><th class="col-actions"></th></tr></thead>
        <tbody>${rows.map((r) => `<tr>
          <td class="col-check"><input type="checkbox" data-scope="portfolio" data-sim="${r.simId}" data-field="portfolioChecked" ${r.checked ? "checked" : ""}></td>
          <td class="col-raison">${r.manual
            ? esc(r.raisonSociale)
            : `<span class="portfolio-link" data-action="load-sim" data-sim="${r.simId}" title="Ouvrir la proposition">${esc(r.raisonSociale)}</span>`}${r.versionSuffix ? ` <span class="tag">${esc(r.versionSuffix)}</span>` : ""}${r.manual ? ' <span class="tag">manuel</span>' : ""}</td>
          <td class="col-contact"><textarea class="portfolio-contact portfolio-autogrow" rows="1" data-scope="portfolio" data-sim="${r.simId}" data-field="contactName">${esc(r.contact)}</textarea></td>
          <td class="col-phone"><input type="text" data-scope="portfolio" data-sim="${r.simId}" data-field="phone" value="${esc((r.phone || "").replace(/\s+/g, ""))}"></td>
          <td class="col-date"><input type="text" inputmode="numeric" placeholder="jj/mm/aa" data-scope="portfolio" data-sim="${r.simId}" data-field="proposalDate" value="${esc(isoToDMY(r.proposalDate))}"></td>
          <td class="col-machine"><textarea class="portfolio-machine portfolio-autogrow" rows="1" data-scope="portfolio" data-sim="${r.simId}" data-field="machine">${esc(r.machine)}</textarea></td>
          ${r.manual
            ? `<td class="col-ca">${euroWrap(`<input type="number" step="any" inputmode="decimal" data-scope="portfolio" data-sim="${r.simId}" data-field="financed" value="${esc(r.financed)}">`)}</td>`
            : `<td class="col-ca">${eur(r.financed, 0)}</td>`}
          ${r.manual
            ? `<td class="col-marge">${euroWrap(`<input type="number" step="any" inputmode="decimal" data-scope="portfolio" data-sim="${r.simId}" data-field="marge" value="${esc(r.marge)}">`)}</td>`
            : `<td class="col-marge">${eur(r.marge, 0)}</td>`}
          <td class="col-signature"><select data-scope="portfolio" data-sim="${r.simId}" data-field="estSignMonth">
            ${Object.keys(PORTFOLIO_MONTH_LABELS).map((k) => `<option value="${k}" ${r.estSignMonth === k ? "selected" : ""}>${PORTFOLIO_MONTH_LABELS[k]}</option>`).join("")}
          </select></td>
          <td class="col-comment"><textarea class="portfolio-comment portfolio-autogrow" rows="2" data-scope="portfolio" data-sim="${r.simId}" data-field="portfolioComment">${esc(r.comment)}</textarea></td>
          <td class="col-actions">${r.manual
            ? `<button class="btn ghost small" data-action="edit-manual-deal" data-sim="${r.simId}" title="Modifier">✎</button> <button class="btn ghost small" data-action="arch-sim" data-sim="${r.simId}" title="Archiver (affaire mise de côté, sort du portefeuille)">🗄</button> <button class="btn ghost small" data-action="del-manual-deal" data-sim="${r.simId}" title="Supprimer définitivement">🗑</button>`
            : `<button class="btn ghost small" data-action="arch-sim" data-sim="${r.simId}" title="Archiver (affaire perdue : sort du portefeuille)">🗄</button>${ADMIN ? ` <button class="btn ghost small" data-action="del-sim" data-sim="${r.simId}" title="Supprimer définitivement">🗑</button>` : ""}`}</td>
        </tr>`).join("")}
        <tr class="total-row"><td class="col-check"></td><td class="col-raison" colspan="2"><b>Total (lignes cochées)</b></td><td class="col-phone"></td><td class="col-date"></td><td class="col-machine"></td>
          <td class="col-ca"><b>${eur(totalCA, 0)}</b></td><td class="col-marge"><b>${eur(totalMarge, 0)}</b></td><td class="col-signature"></td><td class="col-comment"></td><td class="col-actions"></td>
        </tr></tbody>
      </table></div>
    </section>` : ""}`;
  document.querySelectorAll("textarea.portfolio-autogrow").forEach(autoGrowTextarea);
}

function renderAdminUsersList() {
  const box = document.getElementById("admin-users-list"); if (!box) return;
  const uf = (u, k, label, extra) => `<label class="fld"><span>${label}</span>
    <input type="text" data-scope="user" data-uid="${u.id}" data-key="${k}" value="${esc(u[k] || "")}" ${extra || ""}></label>`;
  box.innerHTML = loadUsers().map((u) => `
    <div class="user-row">
      <div class="user-head"><b>${esc(u.name || u.username)}</b>
        <span class="muted small">identifiant : ${esc(u.username)}${u.isAdmin ? " · admin" : ""}${u.id === CURRENT_USER.id ? " · vous" : ""}</span></div>
      <div class="grid">
        ${uf(u, "name", "Nom affiché")}
        ${uf(u, "title", "Fonction")}
        ${uf(u, "phone", "Téléphone fixe")}
        ${uf(u, "mobile", "Portable")}
        ${uf(u, "email", "Email")}
      </div>
      <div class="sim-actions">
        <button class="btn small ghost" data-action="reset-pw" data-uid="${u.id}">Réinitialiser mot de passe</button>
        ${u.id === CURRENT_USER.id ? "" : `<button class="btn small danger" data-action="del-user" data-uid="${u.id}">Supprimer l'utilisateur</button>`}
      </div>
    </div>`).join("");
}

/* Gammes de remise Canon réglables (onglet Administration) : le taux
   commercial fixe le prix machine réellement utilisé dans les propositions,
   le taux réel ne sert qu'à la marge réelle (Marges / vue Réalité). */
const DISCOUNT_RATE_GROUPS = [
  ["wifiIncluded", "Wi-Fi intégré de base — machine & accessoires"],
  ["optionEngine", "Wi-Fi en option — machine & licences de vitesse"],
  ["optionAccessory", "Wi-Fi en option — accessoires"],
];
/* Tableaux de lignes éditables pour l'admin Tarifs Téléphonie : catalogue
   (libellé fixe + prix éditable) et paliers (plage dérivée du palier
   précédent + plafond/prix éditables ; dernier palier = "et +", sans plafond). */
function telCatalogRowsHtml(items, prefix) {
  return items.map((it, i) => `<tr>
    <td>${esc(it.label)}</td>
    <td><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-${prefix}-${i}" value="${esc(it.prix)}"></td>
  </tr>`).join("");
}
function telTierRowsHtml(tiers, prefix) {
  let prevMax = 0;
  return tiers.map((tier, i) => {
    const isLast = tier.max == null;
    const label = isLast ? `${prevMax + 1} et +` : `${prevMax + 1} à ${tier.max}`;
    const row = `<tr>
      <td>${esc(label)}</td>
      <td>${isLast ? `<span class="muted small">—</span>` : `<input type="number" step="1" min="${prevMax + 1}" id="tel-rate-${prefix}-max-${i}" value="${esc(tier.max)}">`}</td>
      <td><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-${prefix}-prix-${i}" value="${esc(tier.prix)}"></td>
    </tr>`;
    prevMax = tier.max;
    return row;
  }).join("");
}
function renderAdminScreen() {
  if (!ADMIN) { renderApp(); return; }
  const rates = currentDiscountRates();
  const telRates = currentTelRates();
  document.getElementById("screen").innerHTML = `
    <section class="card">
      <div class="card-head"><h2>Administration</h2>
        <button class="btn ghost small" data-action="close-admin">← Retour au simulateur</button></div>
    </section>
    <section class="card">
      <div class="card-head"><h2>Utilisateurs</h2>
        <button class="btn" data-action="add-user">＋ Créer un utilisateur</button></div>
      <div id="admin-users-list"></div>
    </section>
    <section class="card">
      <h2>Remises Canon</h2>
      <p class="muted small">Taux appliqués au prix public du catalogue (assets/catalog.json, qui ne stocke
        plus que le prix public brut). Le <b>taux commercial</b> fixe le prix machine utilisé partout dans les
        propositions (configurateur, marge, exports) — c'est celui que Canon te communique avec ton markup. Le
        <b>taux réel</b> (ton vrai taux, avant ce markup) ne sert qu'à calculer la marge réelle d'un dossier
        signé, dans l'onglet Marges (vue « Réalité »), et n'est jamais visible des autres utilisateurs. Modifier
        un taux ici réactualise automatiquement les propositions en cours (prix machine + marge, loyer proposé
        inchangé) à leur prochaine ouverture ou signature — comme pour une hausse de tarif Canon.</p>
      <div class="table-wrap"><table class="margins-table">
        <thead><tr><th>Gamme</th><th>Taux commercial (%)</th><th>Taux réel (%)</th></tr></thead>
        <tbody>
          ${DISCOUNT_RATE_GROUPS.map(([key, label]) => `<tr>
            <td>${esc(label)}</td>
            <td><input type="number" step="0.01" min="0" max="100" inputmode="decimal" id="rate-${key}-commercial" value="${esc(rates[key].commercial)}"></td>
            <td><input type="number" step="0.01" min="0" max="100" inputmode="decimal" id="rate-${key}-reel" value="${esc(rates[key].reel)}"></td>
          </tr>`).join("")}
        </tbody>
      </table></div>
      <div class="actions">
        <button class="btn primary small" data-action="save-discount-rates">Enregistrer les taux</button>
        ${rates.updatedAt ? `<span class="muted small">Dernière modification : ${esc(rates.updatedAt)}</span>` : ""}
      </div>
    </section>
    <section class="card">
      <h2>Tarifs Téléphonie</h2>
      <p class="muted small">Tous les prix mensuels, FAS, GTR, bons d'enregistrement, installation et paliers
        utilisés par le module Téléphonie. Rien n'est jamais figé dans une simulation : une modification ici se
        répercute immédiatement, dans les calculs comme à l'affichage (brouillons en cours et dossiers déjà
        signés compris).</p>

      <div class="subgrid"><h4>Forfaits mobile</h4>
        <div class="table-wrap"><table class="margins-table">
          <thead><tr><th>Forfait</th><th>Prix (€/mois)</th></tr></thead>
          <tbody>${telCatalogRowsHtml(telRates.mobileForfaits, "mobile")}</tbody>
        </table></div>
      </div>

      <div class="subgrid"><h4>Matériel / location</h4>
        <div class="table-wrap"><table class="margins-table">
          <thead><tr><th>Article</th><th>Prix (€)</th></tr></thead>
          <tbody>${telCatalogRowsHtml(telRates.materielCatalog, "materiel")}</tbody>
        </table></div>
      </div>

      <div class="subgrid"><h4>Paliers Centrex (utilisateurs)</h4>
        <div class="table-wrap"><table class="margins-table">
          <thead><tr><th>Palier</th><th>Jusqu'à (qté)</th><th>Prix (€/mois)</th></tr></thead>
          <tbody>${telTierRowsHtml(telRates.centrexTiers, "centrex")}</tbody>
        </table></div>
      </div>

      <div class="subgrid"><h4>Paliers Trunk (lignes simultanées)</h4>
        <div class="table-wrap"><table class="margins-table">
          <thead><tr><th>Palier</th><th>Jusqu'à (qté)</th><th>Prix (€/mois)</th></tr></thead>
          <tbody>${telTierRowsHtml(telRates.trunkTiers, "trunk")}</tbody>
        </table></div>
      </div>

      <div class="subgrid"><h4>Options & FAS</h4>
        <div class="grid">
          <label class="fld"><span>GTR 4h 7/24 (€/mois)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-gtr" value="${esc(telRates.gtr)}"></label>
          <label class="fld"><span>Secours 4G illimité (€/mois)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-secours4g" value="${esc(telRates.secours4g)}"></label>
          <label class="fld"><span>Secours 5G illimité (€/mois)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-secours5g" value="${esc(telRates.secours5g)}"></label>
          <label class="fld"><span>SDA à créer (€/mois)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-sda" value="${esc(telRates.sda)}"></label>
          <label class="fld"><span>Numéro mnémo (€/mois)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-mnemo" value="${esc(telRates.mnemo)}"></label>
          <label class="fld"><span>Numéro à porter — Trunk (FAS, €)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-porttrunk" value="${esc(telRates.portTrunk)}"></label>
          <label class="fld"><span>Carte SIM (FAS, €/carte)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-cartesim" value="${esc(telRates.carteSim)}"></label>
        </div>
      </div>

      <div class="subgrid"><h4>Bons d'enregistrement</h4>
        <div class="grid">
          <label class="fld"><span>1er bon (€)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-bon1er" value="${esc(telRates.bon1er)}"></label>
          <label class="fld"><span>Bons suivants (€, chacun)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-bonsuivant" value="${esc(telRates.bonSuivant)}"></label>
        </div>
      </div>

      <div class="subgrid"><h4>Installation</h4>
        <div class="grid">
          <label class="fld"><span>Forfait de base (€)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-installbase" value="${esc(telRates.installBase)}"></label>
          <label class="fld"><span>Seuil inclus (postes/lignes)</span><input type="number" step="1" min="0" id="tel-rate-installseuil" value="${esc(telRates.installSeuil)}"></label>
          <label class="fld"><span>Supplément au-delà (€/poste)</span><input type="number" step="0.01" min="0" inputmode="decimal" id="tel-rate-installsupp" value="${esc(telRates.installSupp)}"></label>
        </div>
      </div>

      <div class="actions">
        <button class="btn primary small" data-action="save-tel-rates">Enregistrer les tarifs Téléphonie</button>
        ${telRates.updatedAt ? `<span class="muted small">Dernière modification : ${esc(telRates.updatedAt)}</span>` : ""}
      </div>
    </section>`;
  renderAdminUsersList();
}

function renderMachines() {
  document.getElementById("machines").innerHTML = STATE.machines.map((m, i) => machineCard(m, i)).join("");
}

/* Services & abonnements — un bloc par côté. Le libellé est éditable des 2
   côtés (partagé) ; `side` = "sa" ou "sp" pour la valeur affichée. */
function svcRowsSide(m, side) {
  return `<div class="svc-grid">` + m.services.map((sv, idx) => `
    <div class="svc-item">
      <input class="svc-label" type="text" placeholder="${idx < 4 ? "Libellé" : "Autre"}"
        data-scope="svc" data-mid="${m.id}" data-idx="${idx}" data-field="label" value="${esc(sv.label)}">
      <input class="svc-val" type="number" step="any" inputmode="decimal" placeholder="€"
        data-scope="svc" data-mid="${m.id}" data-idx="${idx}" data-field="${side}" value="${esc(sv[side])}">
    </div>`).join("") + `</div>`;
}

function machineCard(m, i) {
  const sasp = STATE.offerType !== "sp";
  const achat = isAchat(STATE);
  const loyerLabel = achat ? "Prix proposé" : `Loyer proposé ${perShort(STATE)}`;
  const loyerCalcLabel = achat ? "Prix proposé (calculé)" : `Loyer proposé (calculé) ${perShort(STATE)}`;
  return `<div class="machine" data-mid="${m.id}">
    <div class="machine-head">
      <strong>Machine ${i + 1}</strong>
      <div class="machine-actions">
        <button class="btn small" data-action="dup-machine" data-mid="${m.id}">Dupliquer</button>
        <button class="btn small danger" data-action="del-machine" data-mid="${m.id}" ${STATE.machines.length <= 1 ? "disabled" : ""}>Supprimer</button>
      </div>
    </div>
    <div class="machine-cols">
      ${sasp ? `<div class="col col-sa">
        <h3>Situation actuelle</h3>
        <div class="grid">${SA_MAIN.map((f) => mField(m.id, f)).join("")}
          <label class="fld"><span>Trimestres restants — mode</span>
            <select data-scope="machine-sel" data-mid="${m.id}" data-key="trimRestantsMode">
              <option value="manuel" ${m.trimRestantsMode !== "calcule" ? "selected" : ""}>Saisie manuelle</option>
              <option value="calcule" ${m.trimRestantsMode === "calcule" ? "selected" : ""}>Calcul auto (date + durée)</option>
            </select></label>
          ${m.trimRestantsMode === "calcule"
            ? `<label class="fld"><span>Date d'installation</span>
                 <input type="date" data-scope="machine" data-mid="${m.id}" data-key="dateInstallationActuelle" value="${esc(m.dateInstallationActuelle)}"></label>
               <label class="fld"><span>Durée du contrat (trimestres)</span>
                 <input type="number" step="1" inputmode="numeric" data-scope="machine" data-mid="${m.id}" data-key="dureeContratActuel" value="${esc(m.dureeContratActuel)}"></label>
               <div class="fld"><span>Trimestres restants (calculé)</span><div class="ro" id="ro-trimrestants-${m.id}"></div></div>`
            : `<label class="fld"><span>Trimestres restants</span>
                 <input type="number" step="any" inputmode="decimal" data-scope="machine" data-mid="${m.id}" data-key="trimRestants" value="${esc(m.trimRestants)}"></label>`}
        </div>
        <label class="fld chk"><input type="checkbox" data-scope="machine" data-mid="${m.id}" data-key="prospect" ${m.prospect ? "checked" : ""}>
          <span>Prospect (chez un concurrent)</span></label>
        <div class="subgrid"><h4>N&B</h4><div class="grid">${SA_NB.map((f) => mField(m.id, f)).join("")}</div></div>
        <div class="subgrid"><h4>Couleur</h4><div class="grid">${SA_COUL.map((f) => mField(m.id, f)).join("")}</div></div>
        <div class="subgrid"><h4>Service &amp; abonnements <small>(actuel)</small></h4>
          ${svcRowsSide(m, "sa")}
        </div>
      </div>` : ""}
      <div class="col col-sp">
        <h3>${sasp ? "Solution proposée" : (achat ? "Proposition (achat)" : "Proposition")}</h3>
        <div class="grid">${mField(m.id, SP_MAIN[0])}
          <label class="fld chk"><input type="checkbox" data-scope="machine" data-mid="${m.id}" data-key="inSitu" ${m.inSitu ? "checked" : ""}>
            <span>In situ</span></label>
        </div>
        <div class="grid sp-price-row">${SP_MAIN.slice(1).map((f) => {
          const html = mField(m.id, f);
          if (f.k !== "prixMachine") return html;
          return `<div class="fld-with-btn">${html}
            <button class="btn small cfg-inline" data-action="open-config" data-mid="${m.id}">🛒 Configurateur${m.machineConfig && m.machineConfig.machine ? " — " + esc(m.machineConfig.machine) : ""}</button></div>`;
        }).join("")}</div>
        <div class="subgrid"><h4>Rachat, cadeau &amp; marge</h4>
          <div class="grid">
            <div class="fld"><span>Rachat (calculé)</span><div class="ro" id="ro-rachat-${m.id}"></div></div>
            <div class="fld"><span>VR</span><div class="ro" id="ro-vr-${m.id}"></div></div>
            <label class="fld money"><span>Cadeau / autre</span>
              ${euroWrap(`<input type="number" step="any" inputmode="decimal" data-scope="machine" data-mid="${m.id}" data-key="cadeaux" value="${esc(m.cadeaux)}">`)}</label>
            <label class="fld wide"><span>Descriptif cadeau / autre</span>
              <input type="text" data-scope="machine" data-mid="${m.id}" data-key="cadeauxLabel" value="${esc(m.cadeauxLabel)}"></label>
            <label class="fld"><span>Mode de calcul</span>
              <select data-scope="machine-sel" data-mid="${m.id}" data-key="margeMode">
                <option value="marge" ${m.margeMode !== "loyer" ? "selected" : ""}>${achat ? "Marge → prix" : "Marge → loyer"}</option>
                <option value="loyer" ${m.margeMode === "loyer" ? "selected" : ""}>${achat ? "Prix → marge" : "Loyer → marge"}</option>
              </select></label>
            ${m.margeMode === "loyer"
              ? `<label class="fld money"><span>${loyerLabel}</span>
                   ${euroWrap(`<input type="number" step="any" inputmode="decimal" data-scope="machine" data-mid="${m.id}" data-key="loyerCible" value="${esc(m.loyerCible)}">`)}</label>
                 <div class="fld"><span>Marge (calculée)</span><div class="ro" id="ro-calc-${m.id}"></div></div>`
              : `<label class="fld money"><span>Marge commerciale</span>
                   ${euroWrap(`<input type="number" step="any" inputmode="decimal" data-scope="machine" data-mid="${m.id}" data-key="marge" value="${esc(m.marge)}">`)}</label>
                 <div class="fld"><span>${loyerCalcLabel}</span><div class="ro" id="ro-calc-${m.id}"></div></div>`}
            ${(ADMIN && !achat) ? `<div class="fld"><span>Coefficient leaser</span><div class="ro" id="coeff-${m.id}"></div></div>` : ""}
          </div>
        </div>
        <div class="subgrid"><h4>N&B proposé</h4>
          <div class="grid">
            <label class="fld"><span>Volume N&B proposé (pages)</span>
              <input type="number" step="any" inputmode="decimal" data-scope="spvol" data-mid="${m.id}" data-key="spVolNB" id="spvol-nb-${m.id}" value="${esc(m.spVolNB)}"></label>
            ${mField(m.id, SP_CC[0])}
          </div>
        </div>
        <div class="subgrid"><h4>Couleur proposé</h4>
          <div class="grid">
            <label class="fld"><span>Volume couleur proposé (pages)</span>
              <input type="number" step="any" inputmode="decimal" data-scope="spvol" data-mid="${m.id}" data-key="spVolCoul" id="spvol-coul-${m.id}" value="${esc(m.spVolCoul)}"></label>
            ${mField(m.id, SP_CC[1])}
          </div>
        </div>
        <div class="subgrid"><h4>Service &amp; abonnements <small>(proposé)</small></h4>
          ${svcRowsSide(m, "sp")}
        </div>
        <div class="subgrid">
          <label class="fld money"><span>Frais de livraison à facturer</span>
            ${euroWrap(`<input type="number" step="any" inputmode="decimal" data-scope="machine" data-mid="${m.id}" data-key="fraisLivraisonFacturer" value="${esc(m.fraisLivraisonFacturer)}">`)}</label>
          <p class="hint">Facturé au client à part (hors financement), s'ajoute à la marge du dossier.</p>
        </div>
      </div>
    </div>
    <div class="machine-sum" id="msum-${m.id}"></div>
  </div>`;
}

function renderAdmin() {
  const panel = document.getElementById("admin-panel");
  if (!panel) return;
  if (!ADMIN) { panel.innerHTML = ""; return; } // coefficient masqué aux non-admin
  if (!COEFF_UNLOCKED) {
    panel.innerHTML = `<button class="btn ghost small" data-action="admin-unlock">🔒 Accès admin</button>`;
    return;
  }
  panel.innerHTML = `
    <div class="admin">
      <div class="admin-head">Réglage admin — coefficient
        <button class="btn ghost small" data-action="admin-lock">Masquer</button></div>
      <div class="grid">
        <label class="fld"><span>Valeur libre (laisser vide = barème ${esc(STATE.leaser)})</span>
          <input type="number" step="any" inputmode="decimal" data-scope="root" data-key="coeffOverride"
            value="${esc(STATE.coeffOverride)}" placeholder="barème automatique"></label>
      </div>
      <div class="admin-actions">
        <button class="btn ghost small" data-action="admin-clear-override">Revenir au barème</button>
      </div>
    </div>`;
}

function renderResults() {
  const achat = isAchat(STATE);
  STATE.machines.forEach((m) => {
    const el = document.getElementById("msum-" + m.id); if (!el) return;
    const r = computeMachine(m, STATE), div = perDivisor(STATE);
    const roR = document.getElementById("ro-rachat-" + m.id);
    if (roR) roR.textContent = eur(r.rachat);
    const roVr = document.getElementById("ro-vr-" + m.id);
    if (roVr) roVr.textContent = eur(r.vr);
    const roTrim = document.getElementById("ro-trimrestants-" + m.id);
    if (roTrim) roTrim.textContent = frNum(r.trimRestantsEff, 0);
    const roC = document.getElementById("ro-calc-" + m.id);
    // Achat : prix proposé = montant unique, jamais divisé par la périodicité (pas de loyer récurrent).
    if (roC) roC.textContent = m.margeMode === "loyer" ? eur(r.margeFinale) : eur(achat ? r.spLoyerT : r.spLoyerT / div);
    const coeffEl = document.getElementById("coeff-" + m.id);
    if (coeffEl) coeffEl.textContent = frNum(r.coeffT, 3) + " %";
    // volumes proposés auto : reflète la valeur calculée tant qu'il n'y a pas d'override
    const nbEl = document.getElementById("spvol-nb-" + m.id);
    if (nbEl && (m.spVolNB === "" || m.spVolNB == null) && document.activeElement !== nbEl) nbEl.value = Math.round(r.sp.volNB);
    const coulEl = document.getElementById("spvol-coul-" + m.id);
    if (coulEl && (m.spVolCoul === "" || m.spVolCoul == null) && document.activeElement !== coulEl) coulEl.value = Math.round(r.sp.volCoul);
    // ligne récap : rachat, prix machine, logistique, cadeau, marge
    const logistique = num(m.livraison) + num(m.retrait) + num(m.installation) + num(m.portageLivraison) + num(m.portageRetrait);
    el.innerHTML = `
      <span>Rachat total : <b>${eur(r.rachat)}</b></span>
      <span>Prix machine : <b>${eur(num(m.prixMachine))}</b></span>
      <span>Livraison + retrait + installation : <b>${eur(logistique)}</b></span>
      <span>Cadeau / autre : <b>${eur(r.cadeaux)}</b></span>
      <span>Marge : <b class="${r.margeFinale < 0 ? "neg" : ""}">${eur(r.margeFinale)}</b></span>`;
  });
  const res = document.getElementById("results"); if (!res) return;
  const c = computeAll(STATE), div = c.divisor, eco = c.savingYear;
  const sasp = STATE.offerType !== "sp";
  if (!sasp) {
    if (achat) {
      // Achat : prix proposé (montant unique) et maintenance (récurrente) sont deux
      // grandeurs de nature différente — jamais additionnées dans un même total.
      const prixTotal = c.rows.reduce((a, r) => a + r.financed, 0);
      res.innerHTML = `
        <h2>Synthèse</h2>
        <div class="totals">
          <div class="tot big"><span>Prix proposé total</span><b>${eur(prixTotal)}</b></div>
          <div class="tot"><span>Maintenance proposée</span><b>${eur(c.spMaintTotal / div)} <small class="unit">${perShort(STATE)}</small></b></div>
        </div>`;
    } else {
      res.innerHTML = `
        <h2>Synthèse (${perAdj(STATE)})</h2>
        <div class="totals">
          <div class="tot big"><span>Solution proposée</span><b>${eur(c.spTotal / div)} <small class="unit">${perShort(STATE)}</small></b>
            <small class="tot-detail">Loyer : ${eur(c.spLoyerTotal / div)} · Maintenance : ${eur(c.spMaintTotal / div)}</small></div>
        </div>
        <p class="muted small">${c.durationTrim} trimestres · ${esc(STATE.leaser)}</p>`;
    }
    return;
  }
  res.innerHTML = `
    <h2>Synthèse (${perAdj(STATE)})</h2>
    <div class="totals">
      <div class="tot"><span>Situation actuelle</span><b>${eur(c.saTotal / div)} <small class="unit">${perShort(STATE)}</small></b>
        <small class="tot-detail">Loyer : ${eur(c.saLoyerTotal / div)}${c.saAssuranceTotal ? ` · Assurance : ${eur(c.saAssuranceTotal / div)}` : ""} · Maintenance : ${eur(c.saMaintTotal / div)}</small></div>
      <div class="tot"><span>Solution proposée</span><b>${eur(c.spTotal / div)} <small class="unit">${perShort(STATE)}</small></b>
        <small class="tot-detail">Loyer : ${eur(c.spLoyerTotal / div)} · Maintenance : ${eur(c.spMaintTotal / div)}</small></div>
      <div class="tot big ${eco >= 0 ? "pos" : "neg"}"><span>${eco >= 0 ? "Économie" : "Surcoût"} annuel</span>
        <b>${eur(Math.abs(eco))}</b><small>${eur(Math.abs(c.savingQuarter) / div)} ${perShort(STATE)} · ${frNum(Math.abs(c.savingPct), 1)} %</small></div>
    </div>
    <p class="muted small">${c.durationTrim} trimestres · ${esc(STATE.leaser)}</p>`;
}

/* ==================== Mode « location groupée » ====================
   Alternative à machineCard() : au lieu d'une « machine » combinant SA+SP+
   loyer+maintenance, on sépare les lignes de Location (loyer combiné,
   financement) des lignes de Maintenance (indépendantes, une par machine).
   Le statut prospect est unique pour tout le dossier. */
function svcRowsSideMaint(ent, side) {
  return `<div class="svc-grid">` + ent.services.map((sv, idx) => `
    <div class="svc-item">
      <input class="svc-label" type="text" placeholder="${idx < 4 ? "Libellé" : "Autre"}"
        data-scope="msvc" data-eid="${ent.id}" data-idx="${idx}" data-field="label" value="${esc(sv.label)}">
      <input class="svc-val" type="number" step="any" inputmode="decimal" placeholder="€"
        data-scope="msvc" data-eid="${ent.id}" data-idx="${idx}" data-field="${side}" value="${esc(sv[side])}">
    </div>`).join("") + `</div>`;
}

function locationEntryHead(loc, i) {
  return `<div class="machine-head">
    <strong>Location ${i + 1}</strong>
    <div class="machine-actions">
      <button class="btn small" data-action="dup-location" data-lid="${loc.id}">Dupliquer</button>
      <button class="btn small danger" data-action="del-location" data-lid="${loc.id}" ${STATE.locations.length <= 1 ? "disabled" : ""}>Supprimer</button>
    </div>
  </div>`;
}

function locationEntryCardSA(loc, i) {
  return `<div class="machine" data-lid="${loc.id}">
    ${locationEntryHead(loc, i)}
    <div class="machine-cols">
      <div class="col col-sa">
        <h3>Situation actuelle</h3>
        <div class="grid">${LOC_SA_MAIN.map((f) => locField(loc.id, f)).join("")}
          <label class="fld"><span>Trimestres restants — mode</span>
            <select data-scope="location-sel" data-lid="${loc.id}" data-key="trimRestantsMode">
              <option value="manuel" ${loc.trimRestantsMode !== "calcule" ? "selected" : ""}>Saisie manuelle</option>
              <option value="calcule" ${loc.trimRestantsMode === "calcule" ? "selected" : ""}>Calcul auto (date + durée)</option>
            </select></label>
          ${loc.trimRestantsMode === "calcule"
            ? `<label class="fld"><span>Date d'installation</span>
                 <input type="date" data-scope="location" data-lid="${loc.id}" data-key="dateInstallationActuelle" value="${esc(loc.dateInstallationActuelle)}"></label>
               <label class="fld"><span>Durée du contrat (trimestres)</span>
                 <input type="number" step="1" inputmode="numeric" data-scope="location" data-lid="${loc.id}" data-key="dureeContratActuel" value="${esc(loc.dureeContratActuel)}"></label>
               <div class="fld"><span>Trimestres restants (calculé)</span><div class="ro" id="ro-loc-trimrestants-${loc.id}"></div></div>`
            : `<label class="fld"><span>Trimestres restants</span>
                 <input type="number" step="any" inputmode="decimal" data-scope="location" data-lid="${loc.id}" data-key="trimRestants" value="${esc(loc.trimRestants)}"></label>`}
        </div>
      </div>
    </div>
  </div>`;
}

function locationEntryCardSP(loc, i) {
  const loyerLabel = `Loyer proposé ${perShort(STATE)}`;
  const loyerCalcLabel = `Loyer proposé (calculé) ${perShort(STATE)}`;
  return `<div class="machine" data-lid="${loc.id}">
    ${locationEntryHead(loc, i)}
    <div class="machine-cols">
      <div class="col col-sp">
        <h3>Solution proposée</h3>
        <div class="grid">${locField(loc.id, LOC_SP_MAIN[0])}
          <label class="fld chk"><input type="checkbox" data-scope="location" data-lid="${loc.id}" data-key="inSitu" ${loc.inSitu ? "checked" : ""}>
            <span>In situ</span></label>
        </div>
        <div class="grid sp-price-row">${LOC_SP_MAIN.slice(1).map((f) => locField(loc.id, f)).join("")}</div>
        <div class="subgrid"><h4>Rachat, cadeau &amp; marge</h4>
          <div class="grid">
            <div class="fld"><span>Rachat (calculé)</span><div class="ro" id="ro-loc-rachat-${loc.id}"></div></div>
            <div class="fld"><span>VR</span><div class="ro" id="ro-loc-vr-${loc.id}"></div></div>
            <label class="fld money"><span>Cadeau / autre</span>
              ${euroWrap(`<input type="number" step="any" inputmode="decimal" data-scope="location" data-lid="${loc.id}" data-key="cadeaux" value="${esc(loc.cadeaux)}">`)}</label>
            <label class="fld wide"><span>Descriptif cadeau / autre</span>
              <input type="text" data-scope="location" data-lid="${loc.id}" data-key="cadeauxLabel" value="${esc(loc.cadeauxLabel)}"></label>
            <label class="fld"><span>Mode de calcul</span>
              <select data-scope="location-sel" data-lid="${loc.id}" data-key="margeMode">
                <option value="marge" ${loc.margeMode !== "loyer" ? "selected" : ""}>Marge → loyer</option>
                <option value="loyer" ${loc.margeMode === "loyer" ? "selected" : ""}>Loyer → marge</option>
              </select></label>
            ${loc.margeMode === "loyer"
              ? `<label class="fld money"><span>${loyerLabel}</span>
                   ${euroWrap(`<input type="number" step="any" inputmode="decimal" data-scope="location" data-lid="${loc.id}" data-key="loyerCible" value="${esc(loc.loyerCible)}">`)}</label>
                 <div class="fld"><span>Marge (calculée)</span><div class="ro" id="ro-loc-calc-${loc.id}"></div></div>`
              : `<label class="fld money"><span>Marge commerciale</span>
                   ${euroWrap(`<input type="number" step="any" inputmode="decimal" data-scope="location" data-lid="${loc.id}" data-key="marge" value="${esc(loc.marge)}">`)}</label>
                 <div class="fld"><span>${loyerCalcLabel}</span><div class="ro" id="ro-loc-calc-${loc.id}"></div></div>`}
            ${ADMIN ? `<div class="fld"><span>Coefficient leaser</span><div class="ro" id="coeff-loc-${loc.id}"></div></div>` : ""}
          </div>
        </div>
        <div class="subgrid">
          <label class="fld money"><span>Frais de livraison à facturer</span>
            ${euroWrap(`<input type="number" step="any" inputmode="decimal" data-scope="location" data-lid="${loc.id}" data-key="fraisLivraisonFacturer" value="${esc(loc.fraisLivraisonFacturer)}">`)}</label>
          <p class="hint">Facturé au client à part (hors financement), s'ajoute à la marge du dossier.</p>
        </div>
      </div>
    </div>
    <div class="machine-sum" id="lsum-${loc.id}"></div>
  </div>`;
}

function maintenanceEntryHead(ent, i) {
  return `<div class="machine-head">
    <strong>Maintenance ${i + 1}</strong>
    <div class="machine-actions">
      <button class="btn small" data-action="dup-maintenance" data-eid="${ent.id}">Dupliquer</button>
      <button class="btn small danger" data-action="del-maintenance" data-eid="${ent.id}" ${STATE.maintenances.length <= 1 ? "disabled" : ""}>Supprimer</button>
    </div>
  </div>`;
}

function maintenanceEntryCardSA(ent, i) {
  return `<div class="machine" data-eid="${ent.id}">
    ${maintenanceEntryHead(ent, i)}
    <div class="machine-cols">
      <div class="col col-sa">
        <h3>Situation actuelle</h3>
        <div class="grid">${MAINT_SA_MAIN.map((f) => maintField(ent.id, f)).join("")}
          <label class="fld"><span>Trimestres restants — mode</span>
            <select data-scope="maintenance-sel" data-eid="${ent.id}" data-key="trimRestantsMode">
              <option value="manuel" ${ent.trimRestantsMode !== "calcule" ? "selected" : ""}>Saisie manuelle</option>
              <option value="calcule" ${ent.trimRestantsMode === "calcule" ? "selected" : ""}>Calcul auto (date + durée)</option>
            </select></label>
          ${ent.trimRestantsMode === "calcule"
            ? `<label class="fld"><span>Date d'installation</span>
                 <input type="date" data-scope="maintenance" data-eid="${ent.id}" data-key="dateInstallationActuelle" value="${esc(ent.dateInstallationActuelle)}"></label>
               <label class="fld"><span>Durée du contrat (trimestres)</span>
                 <input type="number" step="1" inputmode="numeric" data-scope="maintenance" data-eid="${ent.id}" data-key="dureeContratActuel" value="${esc(ent.dureeContratActuel)}"></label>
               <div class="fld"><span>Trimestres restants (calculé)</span><div class="ro" id="ro-maint-trimrestants-${ent.id}"></div></div>`
            : `<label class="fld"><span>Trimestres restants</span>
                 <input type="number" step="any" inputmode="decimal" data-scope="maintenance" data-eid="${ent.id}" data-key="trimRestants" value="${esc(ent.trimRestants)}"></label>`}
          <p class="hint">Utilisé uniquement si « Prospect » est coché (rachat de la maintenance).</p>
        </div>
        <div class="subgrid"><h4>N&amp;B</h4><div class="grid">${SA_NB.map((f) => maintField(ent.id, f)).join("")}</div></div>
        <div class="subgrid"><h4>Couleur</h4><div class="grid">${SA_COUL.map((f) => maintField(ent.id, f)).join("")}</div></div>
        <div class="subgrid"><h4>Service &amp; abonnements <small>(actuel)</small></h4>
          ${svcRowsSideMaint(ent, "sa")}
        </div>
      </div>
    </div>
  </div>`;
}

function maintenanceEntryCardSP(ent, i) {
  return `<div class="machine" data-eid="${ent.id}">
    ${maintenanceEntryHead(ent, i)}
    <div class="machine-cols">
      <div class="col col-sp">
        <h3>Solution proposée</h3>
        <div class="grid">${MAINT_SP_MAIN.map((f) => maintField(ent.id, f)).join("")}</div>
        <div class="subgrid"><h4>N&amp;B proposé</h4>
          <div class="grid">
            <label class="fld"><span>Volume N&amp;B proposé (pages)</span>
              <input type="number" step="any" inputmode="decimal" data-scope="maintspvol" data-eid="${ent.id}" data-key="spVolNB" id="maintspvol-nb-${ent.id}" value="${esc(ent.spVolNB)}"></label>
            ${maintField(ent.id, SP_CC[0])}
          </div>
        </div>
        <div class="subgrid"><h4>Couleur proposé</h4>
          <div class="grid">
            <label class="fld"><span>Volume couleur proposé (pages)</span>
              <input type="number" step="any" inputmode="decimal" data-scope="maintspvol" data-eid="${ent.id}" data-key="spVolCoul" id="maintspvol-coul-${ent.id}" value="${esc(ent.spVolCoul)}"></label>
            ${maintField(ent.id, SP_CC[1])}
          </div>
        </div>
        <div class="subgrid"><h4>Service &amp; abonnements <small>(proposé)</small></h4>
          ${svcRowsSideMaint(ent, "sp")}
        </div>
      </div>
    </div>
    <div class="machine-sum" id="esum-${ent.id}"></div>
  </div>`;
}

function renderGrouped() {
  const el = document.getElementById("grouped"); if (!el) return;
  el.innerHTML = `
    <label class="fld chk"><input type="checkbox" data-scope="root" data-key="groupedProspect" ${STATE.groupedProspect ? "checked" : ""}>
      <span>Prospect (chez un concurrent) — pour tout le dossier</span></label>
    <h2 class="sasp-block-title">Situation actuelle</h2>
    <div class="card-head"><h3>Location</h3>
      <button class="btn small" data-action="add-location">＋ Ajouter une location</button></div>
    <div id="locations-sa">${STATE.locations.map((l, i) => locationEntryCardSA(l, i)).join("")}</div>
    <div class="card-head"><h3>Maintenance</h3>
      <button class="btn small" data-action="add-maintenance">＋ Ajouter une maintenance</button></div>
    <div id="maintenances-sa">${STATE.maintenances.map((x, i) => maintenanceEntryCardSA(x, i)).join("")}</div>
    <h2 class="sasp-block-title sasp-block-title-sp">Solution proposée</h2>
    <div class="card-head"><h3>Location</h3></div>
    <div id="locations-sp">${STATE.locations.map((l, i) => locationEntryCardSP(l, i)).join("")}</div>
    <div class="card-head"><h3>Maintenance</h3></div>
    <div id="maintenances-sp">${STATE.maintenances.map((x, i) => maintenanceEntryCardSP(x, i)).join("")}</div>`;
}

function renderGroupedResults() {
  const c = computeGrouped(STATE), div = c.divisor;
  c.locRows.forEach(({ entry: loc, r }) => {
    const roR = document.getElementById("ro-loc-rachat-" + loc.id); if (roR) roR.textContent = eur(r.rachat);
    const roVr = document.getElementById("ro-loc-vr-" + loc.id); if (roVr) roVr.textContent = eur(r.vr);
    const roTrim = document.getElementById("ro-loc-trimrestants-" + loc.id);
    if (roTrim) roTrim.textContent = frNum(trimRestantsEffectifs(loc), 0);
    const roC = document.getElementById("ro-loc-calc-" + loc.id);
    if (roC) roC.textContent = loc.margeMode === "loyer" ? eur(r.margeFinale) : eur(r.spLoyerT / div);
    const coeffEl = document.getElementById("coeff-loc-" + loc.id);
    if (coeffEl) coeffEl.textContent = frNum(r.coeffT, 3) + " %";
    const el = document.getElementById("lsum-" + loc.id); if (!el) return;
    const logistique = num(loc.livraison) + num(loc.retrait) + num(loc.installation) + num(loc.portageLivraison) + num(loc.portageRetrait);
    el.innerHTML = `
      <span>Rachat total : <b>${eur(r.rachat)}</b></span>
      <span>Prix machine : <b>${eur(num(loc.prixMachine))}</b></span>
      <span>Livraison + retrait + installation : <b>${eur(logistique)}</b></span>
      <span>Cadeau / autre : <b>${eur(r.cadeaux)}</b></span>
      <span>Marge : <b class="${r.margeFinale < 0 ? "neg" : ""}">${eur(r.margeFinale)}</b></span>`;
  });
  c.maintRows.forEach(({ entry: ent, r, rachat }) => {
    const roTrim = document.getElementById("ro-maint-trimrestants-" + ent.id);
    if (roTrim) roTrim.textContent = frNum(trimRestantsEffectifs(ent), 0);
    const nbEl = document.getElementById("maintspvol-nb-" + ent.id);
    if (nbEl && (ent.spVolNB === "" || ent.spVolNB == null) && document.activeElement !== nbEl) nbEl.value = Math.round(r.billedNB);
    const coulEl = document.getElementById("maintspvol-coul-" + ent.id);
    if (coulEl && (ent.spVolCoul === "" || ent.spVolCoul == null) && document.activeElement !== coulEl) coulEl.value = Math.round(r.billedCoul);
    const el = document.getElementById("esum-" + ent.id); if (!el) return;
    el.innerHTML = `
      <span>SA total : <b>${eur(r.saTotal)}</b></span>
      <span>SP total : <b>${eur(r.spTotal)}</b></span>
      ${STATE.groupedProspect ? `<span>Rachat maintenance : <b>${eur(rachat.maintenance)}</b></span>` : ""}`;
  });
  const res = document.getElementById("results"); if (!res) return;
  const eco = c.savingYear;
  res.innerHTML = `
    <h2>Synthèse (${perAdj(STATE)})</h2>
    <div class="totals">
      <div class="tot"><span>Situation actuelle</span><b>${eur(c.saTotal / div)} <small class="unit">${perShort(STATE)}</small></b></div>
      <div class="tot"><span>Solution proposée</span><b>${eur(c.spTotal / div)} <small class="unit">${perShort(STATE)}</small></b></div>
      <div class="tot big ${eco >= 0 ? "pos" : "neg"}"><span>${eco >= 0 ? "Économie" : "Surcoût"} annuel</span>
        <b>${eur(Math.abs(eco))}</b><small>${eur(Math.abs(c.savingQuarter) / div)} ${perShort(STATE)} · ${frNum(Math.abs(c.savingPct), 1)} %</small></div>
    </div>
    <p class="muted small">${c.durationTrim} trimestres · ${esc(STATE.leaser)}</p>`;
}

/* -------------------- Événements -------------------- */
function commit() {
  saveState(STATE);
  if (STATE.simMode === "telephonie") renderTelResults();
  else if (STATE.groupedMode) renderGroupedResults();
  else renderResults();
}

document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.classList && t.classList.contains("portfolio-autogrow")) autoGrowTextarea(t);
  if (t.id && t.id.startsWith("ms-") && t.id !== "ms-marge-preview") {
    const preview = document.getElementById("ms-marge-preview");
    if (preview) preview.textContent = eur(computeManualMarge(manualMarginFieldsFromDom()));
    return;
  }
  if (t.dataset && t.dataset.cfg === "qty") {
    if (CONFIG_DRAFT && CONFIG_DRAFT.items[t.dataset.key]) {
      CONFIG_DRAFT.items[t.dataset.key].qty = Math.max(1, Math.round(num(t.value)) || 1);
      const totalEl = document.getElementById("cfg-total-val");
      if (totalEl) totalEl.textContent = eur(configTotal());
    }
    return;
  }
  if (!t.dataset || !t.dataset.scope) return;
  if (t.dataset.scope === "user" || t.dataset.scope === "portfolio") return; // édité au blur/change (voir "change")
  // <select> (bascule de mode) : géré uniquement au "change" ci-dessous — un <select>
  // déclenche aussi "input" dans les navigateurs, qui tomberait sinon dans le cas
  // générique setPath() en bas de cette fonction et planterait (scope inexistant sur STATE).
  if (t.dataset.scope === "machine-sel" || t.dataset.scope === "location-sel" || t.dataset.scope === "maintenance-sel") return;
  const scope = t.dataset.scope, key = t.dataset.key;
  const val = t.type === "checkbox" ? t.checked : (t.type === "number" ? (t.value === "" ? 0 : num(t.value)) : t.value);
  if (scope === "machine") {
    const m = mById(t.dataset.mid); if (m) m[key] = val;
  } else if (scope === "svc") {
    const m = mById(t.dataset.mid); const sv = m.services[+t.dataset.idx];
    sv[t.dataset.field] = t.dataset.field === "label" ? t.value : (t.value === "" ? 0 : num(t.value));
    if (t.dataset.field === "label") { // libellé partagé : synchronise les 2 blocs
      document.querySelectorAll(`input.svc-label[data-mid="${t.dataset.mid}"][data-idx="${t.dataset.idx}"]`)
        .forEach((el) => { if (el !== t) el.value = t.value; });
    }
  } else if (scope === "spvol") {
    const m = mById(t.dataset.mid); if (m) m[t.dataset.key] = t.value; // "" = auto
  } else if (scope === "location") {
    const l = locById(t.dataset.lid); if (l) l[key] = val;
  } else if (scope === "maintenance") {
    const ent = maintById(t.dataset.eid); if (ent) ent[key] = val;
  } else if (scope === "maintspvol") {
    const ent = maintById(t.dataset.eid); if (ent) ent[t.dataset.key] = t.value; // "" = auto
  } else if (scope === "msvc") {
    const ent = maintById(t.dataset.eid); const sv = ent.services[+t.dataset.idx];
    sv[t.dataset.field] = t.dataset.field === "label" ? t.value : (t.value === "" ? 0 : num(t.value));
    if (t.dataset.field === "label") { // libellé partagé : synchronise les 2 blocs
      document.querySelectorAll(`input.svc-label[data-eid="${t.dataset.eid}"][data-idx="${t.dataset.idx}"]`)
        .forEach((el) => { if (el !== t) el.value = t.value; });
    }
  } else if (scope === "telarr") {
    const arr = telArrByPath(t.dataset.arr);
    const item = arr && arr[+t.dataset.idx];
    if (item) item[t.dataset.field] = val;
  } else if (scope === "root") {
    STATE[key] = (key === "durationTrim") ? parseInt(t.value, 10) : (t.type === "checkbox" ? t.checked : t.value);
    if (key === "groupedMode") { saveState(STATE); renderApp(); return; }
  } else if (scope === "company") {
    STATE.company[key] = val;
    if (key === "repName" && !STATE.company.repEmailManual) {
      const em = document.getElementById("rep-email"); if (em) em.value = repEmail(STATE.company);
    }
    if (key === "repEmail") STATE.company.repEmailManual = true;
  } else {
    setPath(STATE, `${scope}.${key}`, val);
  }
  commit();
});
document.addEventListener("change", (e) => {
  const t = e.target;
  if (t.id === "client-logo-input") {
    const file = t.files && t.files[0];
    if (file) loadClientLogo(file);
    return;
  }
  if (t.dataset && t.dataset.scope === "user") { // édition d'un profil utilisateur (au blur)
    updateUserProfile(t.dataset.uid, { [t.dataset.key]: t.value });
    if (CURRENT_USER && t.dataset.uid === CURRENT_USER.id) { CURRENT_USER[t.dataset.key] = t.value; if (t.dataset.key === "name") updateTopbar(); }
    return;
  }
  if (t.dataset && t.dataset.scope === "portfolio") { // ligne du portefeuille éditée en direct (au blur/change)
    const s = loadSims().find((x) => x.id === t.dataset.sim); if (!s) return;
    if (!ADMIN && s.userId !== CURRENT_USER.id) return;
    const field = t.dataset.field;
    const val = t.type === "checkbox" ? t.checked : t.value;
    if (field === "phone") { if (s.manual) s.phone = val; else setPath(s, "state.client.phone", val); }
    else if (field === "proposalDate") {
      const iso = dmyToIso(val);
      if (!iso) { renderPortfolio(); return; } // format non reconnu : on réaffiche la valeur précédente
      if (s.manual) s.proposalDate = iso; else setPath(s, "state.client.date", iso);
    }
    else if (field === "clientName") s.clientName = val;
    else if (field === "contactName") { if (s.manual) s.contactName = val; else setPath(s, "state.client.contact", val); }
    else if (field === "machine") { if (s.manual) s.machine = val; else s.machineOverride = val; }
    else if (field === "financed") s.financed = num(val);
    else if (field === "marge") s.marge = num(val);
    else if (field === "estSignMonth") s.estSignMonth = val;
    else if (field === "portfolioComment") s.portfolioComment = val;
    else if (field === "portfolioChecked") s.portfolioChecked = val;
    Store.putSim(s).then(() => renderPortfolio());
    return;
  }
  if (t.id === "saved-user-select") {
    SAVED_USER_FILTER = t.value;
    renderSaved();
    return;
  }
  if (t.id === "saved-sort-select") {
    SAVED_SORT = t.value;
    renderSaved();
    return;
  }
  if (t.id === "saved-status-select") {
    SAVED_STATUS_FILTER = t.value;
    renderSaved();
    return;
  }
  if (t.id === "margins-user-select") {
    MARGINS_USER_FILTER = t.value;
    renderMargins();
    return;
  }
  if (t.id === "margins-view-select") {
    MARGINS_VIEW = t.value === "quoted" ? "quoted" : "real";
    renderMargins();
    return;
  }
  if (t.id === "margins-month-select") {
    const now = new Date();
    const curMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    MARGINS_MONTH = t.value === curMonthKey ? "" : t.value;
    renderMargins();
    return;
  }
  if (t.id === "portfolio-user-select") {
    PORTFOLIO_USER_FILTER = t.value;
    renderPortfolio();
    return;
  }
  if (t.id === "portfolio-month-select") {
    PORTFOLIO_MONTH_FILTER = t.value;
    renderPortfolio();
    return;
  }
  if (t.id === "cfg-cat" || t.id === "cfg-machine") {
    if (t.id === "cfg-cat") CONFIG_DRAFT.category = t.value; else CONFIG_DRAFT.machine = t.value;
    CONFIG_DRAFT.machine = t.id === "cfg-cat" ? "" : CONFIG_DRAFT.machine;
    CONFIG_DRAFT.items = {};
    renderConfigBody();
    return;
  }
  if (t.dataset && t.dataset.cfg === "check") {
    const key = t.dataset.key;
    const desig = t.dataset.desig;
    if (!t.checked) {
      delete CONFIG_DRAFT.items[key];
      renderConfigBody();
      return;
    }
    const mach = configMachine();
    const allItems = configAllItems(mach);
    const thisItem = allItems.find((it) => it.designation === desig);
    // Plusieurs exemplaires de la machine (qté >= 2 sur un article du moteur déjà
    // coché — base machine ou licence, ex. 2x imageFORCE C3100) : chaque exemplaire
    // peut avoir sa propre licence / son propre socle, donc on n'empêche plus de
    // cocher 2 articles par ailleurs déclarés incompatibles (ex. socle simple ET
    // socle double) — le total reste juste, même si le configurateur ne distingue
    // pas « quel article va sur quel exemplaire ».
    const multiUnit = mach ? mach.engine.some((it) => {
      const sel = CONFIG_DRAFT.items[configItemKey("engine", it.designation)];
      return sel && num(sel.qty) >= 2;
    }) : false;
    // incompatibilité déclarée par cet article, ou par un article déjà coché
    let conflict = (multiUnit || !thisItem) ? null
      : incompatibleDesignations(thisItem.description, allItems).find((d) => configCheckedDesigs().includes(d));
    if (!conflict && !multiUnit) {
      conflict = configCheckedDesigs().find((d) => {
        const other = allItems.find((it) => it.designation === d);
        return other && incompatibleDesignations(other.description, allItems).includes(desig);
      });
    }
    if (conflict) {
      t.checked = false;
      alert(`« ${desig} » est incompatible avec « ${conflict} », déjà sélectionné. Décochez-le d'abord, ou passe la quantité d'un article du moteur (la machine elle-même ou sa licence) à 2 ou plus si tu configures plusieurs exemplaires avec des options différentes.`);
      return;
    }
    CONFIG_DRAFT.items[key] = { designation: desig, price: num(t.dataset.price), qty: 1 };
    // obligatoire : un seul article requis -> coché automatiquement ; un choix entre
    // plusieurs (groupe "ou") -> seulement un message, l'utilisateur choisit lui-même
    const autoChecked = [];
    const choices = [];
    if (thisItem && mach) {
      obligatoireGroups(thisItem.description, allItems).forEach((group) => {
        if (group.some((d) => configCheckedDesigs().includes(d))) return;
        if (group.length > 1) { choices.push(group); return; }
        const pickDesig = group[0];
        const pickItem = allItems.find((it) => it.designation === pickDesig);
        if (!pickItem) return;
        const pkey = configItemKey(configSectionOf(mach, pickItem), pickDesig);
        CONFIG_DRAFT.items[pkey] = { designation: pickDesig, price: pickItem.price, qty: 1 };
        autoChecked.push(pickDesig);
      });
    }
    renderConfigBody();
    const msgs = [];
    if (autoChecked.length) msgs.push(`coché(e) automatiquement : ${autoChecked.join(", ")}`);
    choices.forEach((group) => msgs.push(`à choisir : ${group.join(" ou ")}`));
    if (msgs.length) alert(`Obligatoire avec « ${desig} » — ${msgs.join(" · ")}.`);
    return;
  }
  if (t.dataset && t.dataset.scope === "telephonie" && t.type === "checkbox") {
    // case à cocher scope="telephonie" (ex. rachat SA Abonnements/Maintenance) :
    // gérée ici, avant le filtre "SELECT uniquement" ci-dessous qui ne concerne
    // que les <select> scope="telephonie" (système, mode marge/loyer…).
    setPath(STATE, `telephonie.${t.dataset.key}`, t.checked);
    saveState(STATE); renderTelephonie();
    return;
  }
  if (t.tagName !== "SELECT") return;
  if (t.dataset.scope === "root") {
    STATE[t.dataset.key] = t.dataset.key === "durationTrim" ? parseInt(t.value, 10) : t.value;
    saveState(STATE);
    if (t.dataset.key === "simMode") {
      // Téléphonie : la proposition est par défaut mensuelle (abonnements télécom facturés au mois).
      if (t.value === "telephonie") STATE.periodiciteProposition = "M";
      saveState(STATE); renderApp(); return;
    }
    if (t.dataset.key === "offerType" || t.dataset.key === "financeMode") {
      // Location groupée uniquement pertinente en SA-SP : on la désactive si on la quitte.
      if (t.dataset.key === "offerType" && t.value !== "sasp") STATE.groupedMode = false;
      // Bascule SA-SP/SP simple ou location/achat : colonne SA et bloc Financement
      // apparaissent/disparaissent, les libellés loyer/prix changent -> rendu complet.
      saveState(STATE); renderApp(); return;
    }
    if (t.dataset.key === "leaser") renderAdmin();
    // périodicité/leaser : rafraîchit les libellés
    if (STATE.groupedMode) { renderGrouped(); renderGroupedResults(); } else { renderMachines(); renderResults(); }
  } else if (t.dataset.scope === "machine-sel") {
    const m = mById(t.dataset.mid); if (m) m[t.dataset.key] = t.value;
    saveState(STATE); renderMachines(); renderResults(); // bascule marge/loyer
  } else if (t.dataset.scope === "location-sel") {
    const l = locById(t.dataset.lid); if (l) l[t.dataset.key] = t.value;
    saveState(STATE); renderGrouped(); renderGroupedResults(); // bascule marge/loyer ou trimestres restants
  } else if (t.dataset.scope === "maintenance-sel") {
    const ent = maintById(t.dataset.eid); if (ent) ent[t.dataset.key] = t.value;
    saveState(STATE); renderGrouped(); renderGroupedResults(); // bascule trimestres restants
  } else if (t.dataset.scope === "telephonie") {
    const v = t.type === "checkbox" ? t.checked : t.value;
    setPath(STATE, `telephonie.${t.dataset.key}`, v);
    saveState(STATE); renderTelephonie(); // système (Centrex/Trunk), mode marge/loyer, bascule rachat SA… : rafraîchit les champs affichés
  } else if (t.dataset.scope === "telarr") {
    const arr = telArrByPath(t.dataset.arr);
    const item = arr && arr[+t.dataset.idx];
    if (item) item[t.dataset.field] = t.value;
    saveState(STATE); renderTelResults();
  }
});


document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]"); if (!btn) return;
  const a = btn.dataset.action, mid = btn.dataset.mid;
  switch (a) {
    case "add-machine": STATE.machines.push(defaultMachine()); saveState(STATE); renderMachines(); renderResults(); break;
    case "dup-machine": {
      const src = mById(mid); const copy = JSON.parse(JSON.stringify(src)); copy.id = cryptoId();
      STATE.machines.splice(STATE.machines.indexOf(src) + 1, 0, copy);
      saveState(STATE); renderMachines(); renderResults(); break;
    }
    case "del-machine":
      if (STATE.machines.length <= 1) break;
      STATE.machines = STATE.machines.filter((x) => x.id !== mid);
      saveState(STATE); renderMachines(); renderResults(); break;
    case "add-location": STATE.locations.push(defaultLocationEntry()); saveState(STATE); renderGrouped(); renderGroupedResults(); break;
    case "dup-location": {
      const src = locById(btn.dataset.lid); const copy = JSON.parse(JSON.stringify(src)); copy.id = cryptoId();
      STATE.locations.splice(STATE.locations.indexOf(src) + 1, 0, copy);
      saveState(STATE); renderGrouped(); renderGroupedResults(); break;
    }
    case "del-location":
      if (STATE.locations.length <= 1) break;
      STATE.locations = STATE.locations.filter((x) => x.id !== btn.dataset.lid);
      saveState(STATE); renderGrouped(); renderGroupedResults(); break;
    case "add-maintenance": STATE.maintenances.push(defaultMaintenanceEntry()); saveState(STATE); renderGrouped(); renderGroupedResults(); break;
    case "dup-maintenance": {
      const src = maintById(btn.dataset.eid); const copy = JSON.parse(JSON.stringify(src)); copy.id = cryptoId();
      STATE.maintenances.splice(STATE.maintenances.indexOf(src) + 1, 0, copy);
      saveState(STATE); renderGrouped(); renderGroupedResults(); break;
    }
    case "del-maintenance":
      if (STATE.maintenances.length <= 1) break;
      STATE.maintenances = STATE.maintenances.filter((x) => x.id !== btn.dataset.eid);
      saveState(STATE); renderGrouped(); renderGroupedResults(); break;
    case "add-telarr": {
      const defaults = {
        connectivites: defaultTelConnectivite, mobiles: defaultTelMobileLine, materiels: defaultTelMateriel,
        "sa.abonnements.items": defaultTelSaItem, "sa.maintenance.items": defaultTelSaItem,
      };
      const make = defaults[btn.dataset.arr]; if (!make) break;
      const arr = telArrByPath(btn.dataset.arr); if (!arr) break;
      arr.push(make());
      saveState(STATE); renderTelephonie(); break;
    }
    case "del-telarr": {
      const arr = telArrByPath(btn.dataset.arr); if (!arr || arr.length <= 1) break;
      arr.splice(+btn.dataset.idx, 1);
      saveState(STATE); renderTelephonie(); break;
    }
    case "reset":
      if (confirm("Réinitialiser toute la saisie ?")) { STATE = defaultState(); LOADED_SIM_ID = ""; saveState(STATE); renderApp(); } break;
    case "export-xlsx":
      try { await exportExcel(STATE, STATE.groupedMode ? computeGrouped(STATE) : computeAll(STATE)); flash("Excel généré."); }
      catch (err) { flash("Erreur Excel : " + err.message, true); console.error(err); } break;
    case "export-pptx":
      flash("Génération du PowerPoint…");
      try { await exportPptx(STATE, computeAll(STATE)); flash("PowerPoint généré."); }
      catch (err) { flash("Erreur PowerPoint : " + err.message, true); console.error(err); } break;
    case "export-pptx-telephonie":
      flash("Génération du PowerPoint…");
      try { await exportPptxTelephonie(STATE, computeTelephonie(STATE)); flash("PowerPoint généré."); }
      catch (err) { flash("Erreur PowerPoint : " + err.message, true); console.error(err); } break;
    case "export-pdf":
      try { await exportPdf(STATE, computeAll(STATE)); flash("PDF généré."); }
      catch (err) { flash("Erreur PDF : " + err.message, true); console.error(err); } break;
    case "admin-unlock": COEFF_UNLOCKED = true; renderAdmin(); break;
    case "admin-lock": COEFF_UNLOCKED = false; renderAdmin(); break;
    case "admin-clear-override":
      STATE.coeffOverride = ""; saveState(STATE); renderAdmin();
      if (STATE.groupedMode) renderGroupedResults(); else renderResults();
      break;
    case "retry-firebase": location.reload(); break;
    case "show-simulateur":
      SHOW_MARGINS = false; SHOW_PORTFOLIO = false; SHOW_ADMIN = false;
      renderApp(); updateTopbar();
      window.scrollTo(0, 0);
      break;
    case "toggle-margins":
      SHOW_MARGINS = true; SHOW_PORTFOLIO = false; SHOW_ADMIN = false;
      if (ADMIN) { try { await ensureCatalog(); } catch (e) {} } // prix réel (taux réel) dans la marge réelle
      renderMargins();
      updateTopbar();
      window.scrollTo(0, 0);
      break;
    case "close-margins":
      SHOW_MARGINS = false; renderApp(); updateTopbar();
      window.scrollTo(0, 0);
      break;
    case "toggle-portfolio":
      SHOW_PORTFOLIO = true; SHOW_MARGINS = false; SHOW_ADMIN = false;
      renderPortfolio();
      updateTopbar();
      window.scrollTo(0, 0);
      break;
    case "close-portfolio":
      SHOW_PORTFOLIO = false; renderApp(); updateTopbar();
      window.scrollTo(0, 0);
      break;
    case "toggle-admin":
      if (!ADMIN) break;
      SHOW_ADMIN = true; SHOW_MARGINS = false; SHOW_PORTFOLIO = false;
      renderAdminScreen();
      updateTopbar();
      window.scrollTo(0, 0);
      break;
    case "close-admin":
      SHOW_ADMIN = false; renderApp(); updateTopbar();
      window.scrollTo(0, 0);
      break;
    case "toggle-user-menu": {
      const dd = document.getElementById("user-menu-dropdown"); if (!dd) break;
      dd.hidden = !dd.hidden;
      break;
    }
    case "open-config": await openConfigModal(mid); break;
    case "close-config": closeConfigModal(); break;
    case "cfg-info": {
      const popup = document.getElementById("cfg-info-popup");
      document.getElementById("cfg-info-text").innerHTML = `<b>${esc(btn.dataset.desig)}</b><br>${esc(btn.dataset.desc)}`;
      popup.hidden = false;
      const r = btn.getBoundingClientRect();
      popup.style.left = Math.max(8, Math.min(r.left, window.innerWidth - popup.offsetWidth - 8)) + "px";
      popup.style.top = Math.min(r.bottom + 6, window.innerHeight - popup.offsetHeight - 8) + "px";
      break;
    }
    case "close-cfg-info": closeConfigInfo(); break;
    case "apply-config": {
      const m = mById(CONFIG_MID); if (!m || !CONFIG_DRAFT) break;
      const items = Object.values(CONFIG_DRAFT.items);
      m.machineConfig = { category: CONFIG_DRAFT.category, machine: CONFIG_DRAFT.machine, items,
        tariffMonth: (CATALOG_META && CATALOG_META.tariffMonth) || "", ratesVersion: currentDiscountRates().version || 0 };
      m.prixMachine = configTotal();
      saveState(STATE); closeConfigModal(); renderMachines(); renderResults();
      flash("Prix machine mis à jour depuis le configurateur.");
      break;
    }
    case "remove-client-logo": STATE.client.logo = ""; saveState(STATE); renderApp(); break;
    case "login": await doLogin(); break;
    case "logout": {
      logout(); CURRENT_USER = null; ADMIN = false; STATE = null;
      const dd = document.getElementById("user-menu-dropdown"); if (dd) dd.hidden = true;
      renderLogin(); updateTopbar();
      break;
    }
    case "new-sim": {
      if (!confirm("Démarrer une nouvelle simulation vierge ? (la saisie en cours non enregistrée sera perdue)")) break;
      openNewSimModal();
      break;
    }
    case "new-sim-cancel": closeNewSimModal(); break;
    case "new-sim-pick-type": {
      const val = btn.dataset.value;
      if (val === "sp") { renderNewSimModalStep("finance"); break; }
      createNewSim("sasp", "location"); closeNewSimModal();
      break;
    }
    case "new-sim-pick-finance": {
      createNewSim("sp", btn.dataset.value); closeNewSimModal();
      break;
    }
    case "toggle-arch": SHOW_ARCHIVED = !SHOW_ARCHIVED; renderApp(); break;
    case "save-sim": {
      const loaded = LOADED_SIM_ID ? loadSims().find((x) => x.id === LOADED_SIM_ID) : null;
      if (loaded && loaded.sold && !ADMIN) { flash("Dossier signé : lecture seule, contactez l'administrateur.", true); break; }
      if (loaded && (ADMIN || loaded.userId === CURRENT_USER.id)) { openSaveModal(loaded); break; }
      const def = STATE.client.name || "Simulation";
      const name = prompt("Nom de la simulation :", def); if (!name) break;
      const existing = loadSims().find((x) => x.userId === CURRENT_USER.id && x.name === name);
      const snap = {
        id: existing ? existing.id : cryptoId(),
        userId: CURRENT_USER.id, userName: CURRENT_USER.name,
        name, clientName: STATE.client.name || "", savedAt: new Date().toLocaleString("fr-FR"),
        createdAt: existing ? existing.createdAt : todayISO(),
        archived: existing ? !!existing.archived : false,
        state: JSON.parse(JSON.stringify(STATE)),
      };
      await Store.putSim(snap); LOADED_SIM_ID = snap.id; renderSaved(); flash("Simulation enregistrée.");
      break;
    }
    case "save-modal-cancel": closeSaveModal(); break;
    case "save-modal-replace": {
      const loaded = loadSims().find((x) => x.id === LOADED_SIM_ID);
      closeSaveModal(); if (!loaded) break;
      const snap = {
        ...loaded, clientName: STATE.client.name || "", savedAt: new Date().toLocaleString("fr-FR"),
        state: JSON.parse(JSON.stringify(STATE)),
      };
      await Store.putSim(snap); renderSaved(); flash("Simulation remplacée.");
      break;
    }
    case "save-modal-newversion": {
      const loaded = loadSims().find((x) => x.id === LOADED_SIM_ID);
      const nextName = btn.dataset.nextName;
      closeSaveModal(); if (!loaded || !nextName) break;
      const snap = {
        id: cryptoId(), userId: loaded.userId, userName: loaded.userName,
        name: nextName, clientName: STATE.client.name || "", savedAt: new Date().toLocaleString("fr-FR"),
        createdAt: todayISO(),
        archived: false, state: JSON.parse(JSON.stringify(STATE)),
      };
      await Store.putSim(snap); LOADED_SIM_ID = snap.id; renderSaved(); flash(`Nouvelle version enregistrée (${nextName}).`);
      break;
    }
    case "load-sim": {
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      if (!ADMIN && s.userId !== CURRENT_USER.id) break;
      STATE = normalizeState(JSON.parse(JSON.stringify(s.state)));
      LOADED_SIM_ID = s.id;
      SHOW_MARGINS = false; SHOW_PORTFOLIO = false;
      // dossier déjà signé : tarif figé au mois de signature, jamais réactualisé à l'ouverture.
      const tariffMsg = s.sold ? "" : await refreshStateTariffs(STATE, {});
      saveState(STATE); renderApp(); updateTopbar();
      flash("Simulation chargée.");
      if (tariffMsg) alert(tariffMsg);
      break;
    }
    case "arch-sim": case "unarch-sim": {
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      if (!ADMIN && (s.userId !== CURRENT_USER.id || s.sold)) break; // dossier signé : réservé à l'admin
      s.archived = (a === "arch-sim"); await Store.putSim(s);
      if (SHOW_PORTFOLIO) renderPortfolio(); else renderSaved();
      break;
    }
    case "rename-sim": {
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      if (!ADMIN && (s.userId !== CURRENT_USER.id || s.sold)) break; // dossier signé : réservé à l'admin
      const name = prompt("Nouveau nom de la simulation :", s.name || s.clientName || ""); if (!name) break;
      s.name = name; await Store.putSim(s); renderSaved();
      flash("Simulation renommée.");
      break;
    }
    case "open-manual-sale": MANUAL_SALE_OPEN = true; MANUAL_SALE_EDIT_ID = ""; REAL_EDIT_KEY = ""; QUOTED_EDIT_KEY = ""; renderMargins(); break;
    case "edit-manual-sale": {
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      if (!ADMIN && s.userId !== CURRENT_USER.id) break;
      MANUAL_SALE_OPEN = true; MANUAL_SALE_EDIT_ID = s.id; REAL_EDIT_KEY = ""; QUOTED_EDIT_KEY = "";
      renderMargins();
      break;
    }
    case "cancel-manual-sale": MANUAL_SALE_OPEN = false; MANUAL_SALE_EDIT_ID = ""; renderMargins(); break;
    case "save-manual-sale": {
      const val = (id) => document.getElementById(id).value;
      const client = val("ms-client").trim();
      if (!client) { alert("Le nom du client est obligatoire."); break; }
      const editId = btn.dataset.sim;
      const existing = editId ? loadSims().find((x) => x.id === editId) : null;
      if (editId && (!existing || (!ADMIN && existing.userId !== CURRENT_USER.id))) break;
      const sale = existing || {
        id: cryptoId(), userId: CURRENT_USER.id, userName: CURRENT_USER.name, manual: true, sold: true,
      };
      const userEl = document.getElementById("ms-user"); // admin seulement : rattache la vente à un autre commercial
      if (userEl) { const u = getUserById(userEl.value); if (u) { sale.userId = u.id; sale.userName = u.name; } }
      sale.soldAt = val("ms-date") || todayISO();
      sale.clientName = client; sale.prospect = val("ms-type") === "prospect"; sale.machine = val("ms-machine").trim();
      MANUAL_MARGIN_INPUT_COLS.forEach(([k]) => { sale[k] = num(val("ms-" + k)); });
      sale.marge = computeManualMarge(sale);
      await Store.putSim(sale);
      MANUAL_SALE_OPEN = false; MANUAL_SALE_EDIT_ID = "";
      renderMargins();
      flash(existing ? "Vente modifiée." : "Vente ajoutée.");
      break;
    }
    case "del-manual-sale": {
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      if (!ADMIN && s.userId !== CURRENT_USER.id) break;
      if (!confirm("Supprimer cette vente saisie manuellement ?")) break;
      await Store.removeSim(s.id);
      renderMargins();
      break;
    }
    case "rename-machine-col": {
      const label = prompt("Nom de la colonne :", PORTFOLIO_MACHINE_LABEL); if (!label) break;
      PORTFOLIO_MACHINE_LABEL = label;
      try { localStorage.setItem("levad_portfolio_machine_label", label); } catch (e) {}
      renderPortfolio();
      break;
    }
    case "open-manual-deal": MANUAL_DEAL_OPEN = true; MANUAL_DEAL_EDIT_ID = ""; renderPortfolio(); break;
    case "edit-manual-deal": {
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      if (!ADMIN && s.userId !== CURRENT_USER.id) break;
      MANUAL_DEAL_OPEN = true; MANUAL_DEAL_EDIT_ID = s.id;
      renderPortfolio();
      break;
    }
    case "cancel-manual-deal": MANUAL_DEAL_OPEN = false; MANUAL_DEAL_EDIT_ID = ""; renderPortfolio(); break;
    case "save-manual-deal": {
      const val = (id) => document.getElementById(id).value;
      const clientName = val("md-clientName").trim();
      if (!clientName) { alert("La raison sociale est obligatoire."); break; }
      const editId = btn.dataset.sim;
      const existing = editId ? loadSims().find((x) => x.id === editId) : null;
      if (editId && (!existing || (!ADMIN && existing.userId !== CURRENT_USER.id))) break;
      const deal = existing || {
        id: cryptoId(), userId: CURRENT_USER.id, userName: CURRENT_USER.name, manual: true, sold: false,
      };
      deal.savedAt = new Date().toLocaleString("fr-FR");
      deal.clientName = clientName;
      deal.contactName = val("md-contactName").trim();
      deal.phone = val("md-phone").trim();
      deal.proposalDate = val("md-proposalDate");
      deal.machine = val("md-machine").trim();
      deal.financed = num(val("md-financed"));
      deal.marge = num(val("md-marge"));
      deal.estSignMonth = val("md-estSignMonth");
      deal.portfolioComment = val("md-comment").trim();
      await Store.putSim(deal);
      MANUAL_DEAL_OPEN = false; MANUAL_DEAL_EDIT_ID = "";
      renderPortfolio();
      flash(existing ? "Affaire modifiée." : "Affaire ajoutée.");
      break;
    }
    case "del-manual-deal": {
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      if (!ADMIN && s.userId !== CURRENT_USER.id) break;
      if (!confirm("Supprimer cette affaire saisie manuellement ?")) break;
      await Store.removeSim(s.id);
      renderPortfolio();
      break;
    }
    case "edit-real-margin": {
      if (!ADMIN) break; // markup réel : réservé à l'administrateur
      MANUAL_SALE_OPEN = false; MANUAL_SALE_EDIT_ID = ""; QUOTED_EDIT_KEY = "";
      REAL_EDIT_KEY = `${btn.dataset.sim}::${btn.dataset.midx}`;
      renderMargins();
      break;
    }
    case "cancel-real-margin": REAL_EDIT_KEY = ""; renderMargins(); break;
    case "save-real-margin": {
      if (!ADMIN) break;
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      const mIdx = +btn.dataset.midx;
      const ov = {};
      REAL_MARGIN_FIELDS.forEach(([k]) => { const el = document.getElementById("rm-" + k); ov[k] = el ? el.value : ""; });
      if (!Array.isArray(s.realOverrides)) s.realOverrides = [];
      s.realOverrides[mIdx] = ov;
      await Store.putSim(s);
      REAL_EDIT_KEY = "";
      renderMargins();
      flash("Marge réelle enregistrée.");
      break;
    }
    case "clear-real-margin": {
      if (!ADMIN) break;
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      const mIdx = +btn.dataset.midx;
      if (Array.isArray(s.realOverrides)) s.realOverrides[mIdx] = {};
      await Store.putSim(s);
      REAL_EDIT_KEY = "";
      renderMargins();
      flash("Markup réel effacé.");
      break;
    }
    case "edit-quoted-rachat": {
      if (!ADMIN) break; // correction du simulateur : réservée à l'administrateur
      MANUAL_SALE_OPEN = false; MANUAL_SALE_EDIT_ID = ""; REAL_EDIT_KEY = "";
      QUOTED_EDIT_KEY = `${btn.dataset.sim}::${btn.dataset.midx}`;
      renderMargins();
      break;
    }
    case "cancel-quoted-rachat": QUOTED_EDIT_KEY = ""; renderMargins(); break;
    case "save-quoted-rachat": {
      if (!ADMIN) break;
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      const mIdx = +btn.dataset.midx;
      if (!s.state || !Array.isArray(s.state.machines) || !s.state.machines[mIdx]) break;
      const locEl = document.getElementById("qr-rachatLocationOverride");
      const maintEl = document.getElementById("qr-rachatMaintenanceOverride");
      const financedEl = document.getElementById("qr-financedQuoted");
      s.state.machines[mIdx].rachatLocationOverride = locEl ? locEl.value : "";
      s.state.machines[mIdx].rachatMaintenanceOverride = maintEl ? maintEl.value : "";
      if (!Array.isArray(s.quotedOverrides)) s.quotedOverrides = [];
      s.quotedOverrides[mIdx] = { financedQuoted: financedEl ? financedEl.value : "" };
      await Store.putSim(s);
      QUOTED_EDIT_KEY = "";
      renderMargins();
      flash("Correction enregistrée.");
      break;
    }
    case "clear-quoted-rachat": {
      if (!ADMIN) break;
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      const mIdx = +btn.dataset.midx;
      if (s.state && Array.isArray(s.state.machines) && s.state.machines[mIdx]) {
        s.state.machines[mIdx].rachatLocationOverride = "";
        s.state.machines[mIdx].rachatMaintenanceOverride = "";
      }
      if (Array.isArray(s.quotedOverrides)) s.quotedOverrides[mIdx] = {};
      await Store.putSim(s);
      QUOTED_EDIT_KEY = "";
      renderMargins();
      flash("Correction effacée, retour au calcul automatique.");
      break;
    }
    case "sell-sim": {
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      if (!ADMIN && s.userId !== CURRENT_USER.id) break;
      const defaultDate = s.soldAt || (s.state && s.state.client && s.state.client.date) || todayISO();
      openDateModal(s.id, defaultDate, s.signedPeriodicite);
      break;
    }
    case "edit-sold-date": {
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      if (!ADMIN) break; // dossier déjà signé : modification réservée à l'administrateur
      const defaultDate = s.soldAt || (s.state && s.state.client && s.state.client.date) || todayISO();
      openDateModal(s.id, defaultDate, s.signedPeriodicite);
      break;
    }
    case "unsell-sim": {
      const s = loadSims().find((x) => x.id === btn.dataset.sim); if (!s) break;
      if (!ADMIN) break; // dossier signé : repasser en proposition réservé à l'administrateur
      s.sold = false;
      await Store.putSim(s); renderSaved();
      flash("Repassée en proposition.");
      break;
    }
    case "date-modal-today":
      document.getElementById("date-modal-input").value = todayISO();
      break;
    case "date-modal-cancel":
      closeDateModal();
      break;
    case "date-modal-confirm": {
      const iso = document.getElementById("date-modal-input").value;
      if (!iso) { alert("Merci de choisir une date."); break; }
      const s = loadSims().find((x) => x.id === DATE_MODAL_SIM);
      let tariffMsg = "";
      if (s && (ADMIN || (s.userId === CURRENT_USER.id && !s.sold))) {
        const firstSigning = !s.sold; // simple modification de la date d'un dossier déjà signé : pas de ré-actualisation
        s.sold = true; s.soldAt = iso;
        s.signedPeriodicite = document.getElementById("date-modal-periodicite").value === "M" ? "M" : "T";
        if (firstSigning && s.state) {
          // Signature : applique le tarif Canon du mois de signature, qui fige le dossier (toujours, même
          // si le mois du catalogue n'a pas changé depuis la config, pour appliquer explicitement le tarif courant).
          const st = normalizeState(JSON.parse(JSON.stringify(s.state)));
          tariffMsg = await refreshStateTariffs(st, { force: true });
          s.state = st;
          if (LOADED_SIM_ID === s.id) { STATE = st; saveState(STATE); renderApp(); } // dossier en cours d'édition : reflète l'actualisation à l'écran
        }
        await Store.putSim(s);
      }
      closeDateModal();
      renderSaved();
      flash("Date de signature enregistrée.");
      if (tariffMsg) alert(tariffMsg);
      break;
    }
    case "del-sim": {
      if (!ADMIN) break;
      if (!confirm("Supprimer définitivement cette simulation ?")) break;
      await Store.removeSim(btn.dataset.sim);
      if (SHOW_PORTFOLIO) renderPortfolio(); else renderSaved();
      break;
    }
    case "add-user": {
      if (!ADMIN) break;
      const username = prompt("Identifiant (pour se connecter) :"); if (!username) break;
      const name = prompt("Nom affiché :", username) || username;
      const pw = prompt("Mot de passe initial :"); if (!pw) break;
      const title = prompt("Fonction (optionnel) :", "Ingénieur(e) Commercial(e)") || "";
      const phone = prompt("Téléphone fixe :", "01 70 72 19 40") || "";
      const mobile = prompt("Portable (optionnel) :", "") || "";
      const email = prompt("Email (vide = auto prénom+nom) :", "") || "";
      try { await createUser({ username, name, title, phone, mobile, email, password: pw, isAdmin: false });
        renderAdminUsersList(); flash("Utilisateur créé."); }
      catch (err) { alert(err.message); }
      break;
    }
    case "del-user": {
      if (!ADMIN) break;
      const u = getUserById(btn.dataset.uid); if (!u) break;
      if (!confirm(`Supprimer l'utilisateur « ${u.name} » ?`)) break;
      deleteUser(u.id); renderAdminUsersList();
      break;
    }
    case "reset-pw": {
      if (!ADMIN) break;
      const u = getUserById(btn.dataset.uid); if (!u) break;
      const pw = prompt(`Nouveau mot de passe pour « ${u.name} » :`); if (!pw) break;
      await resetUserPassword(u.id, pw); flash("Mot de passe réinitialisé.");
      break;
    }
    case "save-discount-rates": {
      if (!ADMIN) break;
      const val = (id) => {
        const v = num(document.getElementById(id).value);
        return Math.min(100, Math.max(0, v));
      };
      const patch = {};
      DISCOUNT_RATE_GROUPS.forEach(([key]) => {
        patch[key] = { commercial: val(`rate-${key}-commercial`), reel: val(`rate-${key}-reel`) };
      });
      try {
        await saveDiscountRates(patch);
        repriceCatalog();
        renderAdminScreen();
        flash("Taux de remise enregistrés.");
      } catch (err) {
        alert("Échec de l'enregistrement (règles Firestore à republier ?) : " + (err && err.message ? err.message : err));
      }
      break;
    }
    case "save-tel-rates": {
      if (!ADMIN) break;
      const valNum = (id, min = 0) => Math.max(min, num(document.getElementById(id).value));
      try {
        const cur = currentTelRates();
        const mobileForfaits = cur.mobileForfaits.map((f, i) => ({ label: f.label, prix: valNum(`tel-rate-mobile-${i}`) }));
        const materielCatalog = cur.materielCatalog.map((c, i) => ({ label: c.label, prix: valNum(`tel-rate-materiel-${i}`) }));
        const centrexTiers = cur.centrexTiers.map((tier, i) => ({
          max: tier.max == null ? null : valNum(`tel-rate-centrex-max-${i}`, 1),
          prix: valNum(`tel-rate-centrex-prix-${i}`),
        }));
        const trunkTiers = cur.trunkTiers.map((tier, i) => ({
          max: tier.max == null ? null : valNum(`tel-rate-trunk-max-${i}`, 1),
          prix: valNum(`tel-rate-trunk-prix-${i}`),
        }));
        const patchTel = {
          mobileForfaits, materielCatalog, centrexTiers, trunkTiers,
          gtr: valNum("tel-rate-gtr"), secours4g: valNum("tel-rate-secours4g"), secours5g: valNum("tel-rate-secours5g"),
          sda: valNum("tel-rate-sda"), mnemo: valNum("tel-rate-mnemo"), portTrunk: valNum("tel-rate-porttrunk"), carteSim: valNum("tel-rate-cartesim"),
          bon1er: valNum("tel-rate-bon1er"), bonSuivant: valNum("tel-rate-bonsuivant"),
          installBase: valNum("tel-rate-installbase"), installSeuil: valNum("tel-rate-installseuil"), installSupp: valNum("tel-rate-installsupp"),
        };
        await saveTelRates(patchTel);
        renderAdminScreen();
        flash("Tarifs Téléphonie enregistrés.");
      } catch (err) {
        alert("Échec de l'enregistrement (règles Firestore à republier ?) : " + (err && err.message ? err.message : err));
      }
      break;
    }
  }
});
document.addEventListener("click", (e) => {
  const popup = document.getElementById("cfg-info-popup");
  if (popup && !popup.hidden && !e.target.closest("#cfg-info-popup") && !e.target.closest(".cfg-info-btn")) {
    popup.hidden = true;
  }
  const dd = document.getElementById("user-menu-dropdown");
  if (dd && !dd.hidden && !e.target.closest("#user-menu")) dd.hidden = true;
});

function flash(msg, err) {
  const el = document.getElementById("status"); if (!el) return;
  el.textContent = msg; el.className = "status" + (err ? " err" : " ok");
  clearTimeout(flash._t); flash._t = setTimeout(() => { el.textContent = ""; el.className = "status"; }, 4000);
}

/* -------------------- Thème -------------------- */
(function theme() {
  const saved = localStorage.getItem("levad_theme");
  if (saved) document.documentElement.dataset.theme = saved;
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#theme-toggle")) return;
    const cur = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = cur; localStorage.setItem("levad_theme", cur);
  });
})();

start();
