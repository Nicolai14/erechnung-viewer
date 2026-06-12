"use strict";

/* ---------------------------------------------------------------------------
   E-Rechnung Viewer - client-side Parser fuer XRechnung (UBL + UN/CEFACT CII)
   und ZUGFeRD (XML eingebettet in PDF). Es verlaesst keine Datei den Browser.
--------------------------------------------------------------------------- */

const CONFIG = {
  // Reichweitenzaehlung: anonyme Ereigniszaehler (kein Cookie, keine personenbez. Daten).
  counterBase: "https://api.counterapi.dev/v1/erechnung-viewer",
  // Pro-Vormerkung: Formular-Backend (leitet die E-Mail an unseren Posteingang).
  signupEndpoint: "https://formsubmit.co/ajax/6gze8r4md17w@web-library.net",
  demoUrl: "samples/demo.xml"
};

/* ---------- kleine Helfer fuer namespace-toleranten XML-Zugriff ---------- */
const lname = (el) => (el.localName || el.tagName || "").replace(/^.*:/, "");

function firstDesc(node, name) {
  if (!node) return null;
  const stack = [...node.children];
  while (stack.length) {
    const el = stack.shift();
    if (lname(el) === name) return el;
    for (const c of el.children) stack.push(c);
  }
  return null;
}
function allDesc(node, name) {
  const out = [];
  if (!node) return out;
  const walk = (n) => { for (const c of n.children) { if (lname(c) === name) out.push(c); walk(c); } };
  walk(node);
  return out;
}
function directChild(node, name) {
  if (!node) return null;
  for (const c of node.children) if (lname(c) === name) return c;
  return null;
}
const txt = (el) => (el && el.textContent ? el.textContent.trim() : "");
const childTxt = (node, name) => txt(directChild(node, name));
const descTxt = (node, name) => txt(firstDesc(node, name));

/* ---------- Formatierung ---------- */
function fmtMoney(value, currency) {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(String(value).replace(",", "."));
  if (Number.isNaN(n)) return value;
  try {
    return new Intl.NumberFormat("de-DE", { style: "currency", currency: currency || "EUR" }).format(n);
  } catch (e) {
    return n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " " + (currency || "");
  }
}
function fmtNum(value) {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(String(value).replace(",", "."));
  if (Number.isNaN(n)) return value;
  return n.toLocaleString("de-DE", { maximumFractionDigits: 4 });
}
function fmtDate(value) {
  if (!value) return "";
  let v = value.trim();
  // CII Format 102: YYYYMMDD
  let m = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  // ISO YYYY-MM-DD (evtl. mit Zeit)
  m = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  return v;
}

/* UN/ECE Mengeneinheiten (gaengigste) */
const UNITS = {
  C62: "Stück", H87: "Stück", XPP: "Stück", EA: "Stück", PCE: "Stück",
  HUR: "Std.", DAY: "Tag", MON: "Monat", ANN: "Jahr", WEE: "Woche",
  KGM: "kg", GRM: "g", TNE: "t", LTR: "l", MLT: "ml",
  MTR: "m", CMT: "cm", MMT: "mm", KMT: "km", MTK: "m²", MTQ: "m³",
  KWH: "kWh", SET: "Satz", PR: "Paar", P1: "%", ZZ: ""
};
const unitLabel = (code) => code ? (UNITS[code] || code) : "";

/* ---------- Normalisiertes Rechnungsmodell ---------- */
function emptyModel() {
  return {
    format: "", profile: "", invoiceNumber: "", typeName: "Rechnung",
    issueDate: "", dueDate: "", currency: "EUR",
    seller: { name: "", address: "", vat: "", contact: "" },
    buyer: { name: "", address: "", vat: "" },
    lines: [], taxBreakdown: [],
    totals: { net: "", tax: "", gross: "", payable: "", prepaid: "" },
    payment: { iban: "", bic: "", terms: "", reference: "" },
    notes: []
  };
}

function parseAddress(addrEl, isCII) {
  if (!addrEl) return "";
  const parts = [];
  if (isCII) {
    const line1 = childTxt(addrEl, "LineOne");
    const pc = childTxt(addrEl, "PostcodeCode");
    const city = childTxt(addrEl, "CityName");
    const country = childTxt(addrEl, "CountryID");
    if (line1) parts.push(line1);
    const pcCity = [pc, city].filter(Boolean).join(" ");
    if (pcCity) parts.push(pcCity);
    if (country) parts.push(country);
  } else {
    const street = childTxt(addrEl, "StreetName");
    const add = childTxt(addrEl, "AdditionalStreetName");
    const pc = childTxt(addrEl, "PostalZone");
    const city = childTxt(addrEl, "CityName");
    const country = descTxt(directChild(addrEl, "Country"), "IdentificationCode");
    if (street) parts.push(street);
    if (add) parts.push(add);
    const pcCity = [pc, city].filter(Boolean).join(" ");
    if (pcCity) parts.push(pcCity);
    if (country) parts.push(country);
  }
  return parts.join("\n");
}

/* ---------- UBL (Invoice / CreditNote) ---------- */
function parseUBL(root) {
  const m = emptyModel();
  m.format = "XRechnung (UBL)";
  m.profile = descTxt(firstDesc(root, "CustomizationID"), null) || childTxt(root, "CustomizationID");
  m.invoiceNumber = childTxt(root, "ID");
  m.issueDate = childTxt(root, "IssueDate");
  m.dueDate = childTxt(root, "DueDate");
  m.currency = childTxt(root, "DocumentCurrencyCode") || "EUR";
  if (lname(root) === "CreditNote") m.typeName = "Gutschrift";

  for (const n of allDesc(root, "Note")) { const t = txt(n); if (t) m.notes.push(t); }

  const sup = firstDesc(root, "AccountingSupplierParty");
  const cus = firstDesc(root, "AccountingCustomerParty");
  const sParty = firstDesc(sup, "Party");
  const cParty = firstDesc(cus, "Party");
  m.seller.name = descTxt(firstDesc(sParty, "PartyLegalEntity"), "RegistrationName") || descTxt(firstDesc(sParty, "PartyName"), "Name");
  m.buyer.name = descTxt(firstDesc(cParty, "PartyLegalEntity"), "RegistrationName") || descTxt(firstDesc(cParty, "PartyName"), "Name");
  m.seller.address = parseAddress(firstDesc(sParty, "PostalAddress"), false);
  m.buyer.address = parseAddress(firstDesc(cParty, "PostalAddress"), false);
  // USt-IdNr: PartyTaxScheme/CompanyID
  const sTax = firstDesc(sParty, "PartyTaxScheme");
  m.seller.vat = sTax ? childTxt(sTax, "CompanyID") : "";
  const cTax = firstDesc(cParty, "PartyTaxScheme");
  m.buyer.vat = cTax ? childTxt(cTax, "CompanyID") : "";
  const sContact = firstDesc(sParty, "Contact");
  if (sContact) m.seller.contact = [childTxt(sContact, "Name"), childTxt(sContact, "Telephone"), childTxt(sContact, "ElectronicMail")].filter(Boolean).join(" · ");

  // Zahlung
  const pm = firstDesc(root, "PaymentMeans");
  if (pm) {
    const acc = firstDesc(pm, "PayeeFinancialAccount");
    if (acc) { m.payment.iban = childTxt(acc, "ID"); m.payment.bic = descTxt(firstDesc(acc, "FinancialInstitutionBranch"), "ID"); }
    m.payment.reference = childTxt(pm, "PaymentID");
  }
  const pt = firstDesc(root, "PaymentTerms");
  if (pt) m.payment.terms = childTxt(pt, "Note");

  // Positionen
  const lineTag = lname(root) === "CreditNote" ? "CreditNoteLine" : "InvoiceLine";
  const qtyTag = lname(root) === "CreditNote" ? "CreditedQuantity" : "InvoicedQuantity";
  for (const li of allDesc(root, lineTag)) {
    const item = firstDesc(li, "Item");
    const qtyEl = directChild(li, qtyTag);
    const priceEl = firstDesc(li, "Price");
    const taxCat = firstDesc(item, "ClassifiedTaxCategory");
    m.lines.push({
      name: childTxt(item, "Name") || "",
      desc: childTxt(item, "Description") || "",
      qty: qtyEl ? txt(qtyEl) : "",
      unit: qtyEl ? unitLabel(qtyEl.getAttribute("unitCode")) : "",
      unitPrice: priceEl ? childTxt(priceEl, "PriceAmount") : "",
      net: childTxt(li, "LineExtensionAmount"),
      taxPercent: taxCat ? childTxt(taxCat, "Percent") : ""
    });
  }

  // Steueraufschluesselung
  for (const tt of allDesc(root, "TaxTotal")) {
    for (const sub of allDesc(tt, "TaxSubtotal")) {
      const cat = firstDesc(sub, "TaxCategory");
      m.taxBreakdown.push({
        base: childTxt(sub, "TaxableAmount"),
        percent: cat ? childTxt(cat, "Percent") : "",
        amount: childTxt(sub, "TaxAmount")
      });
    }
  }
  const taxTotalEl = firstDesc(root, "TaxTotal");
  m.totals.tax = taxTotalEl ? childTxt(taxTotalEl, "TaxAmount") : "";

  const lmt = firstDesc(root, "LegalMonetaryTotal");
  if (lmt) {
    m.totals.net = childTxt(lmt, "TaxExclusiveAmount");
    m.totals.gross = childTxt(lmt, "TaxInclusiveAmount");
    m.totals.payable = childTxt(lmt, "PayableAmount");
    m.totals.prepaid = childTxt(lmt, "PrepaidAmount");
  }
  return m;
}

/* ---------- CII (CrossIndustryInvoice) ---------- */
function parseCII(root) {
  const m = emptyModel();
  m.format = "ZUGFeRD / XRechnung (CII)";
  const ctx = firstDesc(root, "ExchangedDocumentContext");
  m.profile = ctx ? descTxt(firstDesc(ctx, "GuidelineSpecifiedDocumentContextParameter"), "ID") : "";
  const ed = firstDesc(root, "ExchangedDocument");
  m.invoiceNumber = ed ? childTxt(ed, "ID") : "";
  m.issueDate = ed ? descTxt(firstDesc(ed, "IssueDateTime"), "DateTimeString") : "";
  const typeCode = ed ? childTxt(ed, "TypeCode") : "";
  if (typeCode === "381") m.typeName = "Gutschrift";
  if (ed) for (const note of allDesc(ed, "IncludedNote")) { const c = childTxt(note, "Content"); if (c) m.notes.push(c); }

  const tx = firstDesc(root, "SupplyChainTradeTransaction");
  const agreement = firstDesc(tx, "ApplicableHeaderTradeAgreement");
  const settlement = firstDesc(tx, "ApplicableHeaderTradeSettlement");

  const sParty = firstDesc(agreement, "SellerTradeParty");
  const bParty = firstDesc(agreement, "BuyerTradeParty");
  m.seller.name = childTxt(sParty, "Name");
  m.buyer.name = childTxt(bParty, "Name");
  m.seller.address = parseAddress(firstDesc(sParty, "PostalTradeAddress"), true);
  m.buyer.address = parseAddress(firstDesc(bParty, "PostalTradeAddress"), true);
  // USt-IdNr: SpecifiedTaxRegistration/ID mit schemeID VA
  if (sParty) for (const reg of allDesc(sParty, "SpecifiedTaxRegistration")) { const id = directChild(reg, "ID"); if (id && (id.getAttribute("schemeID") === "VA" || !id.getAttribute("schemeID"))) { m.seller.vat = txt(id); break; } }
  if (bParty) for (const reg of allDesc(bParty, "SpecifiedTaxRegistration")) { const id = directChild(reg, "ID"); if (id && id.getAttribute("schemeID") === "VA") { m.buyer.vat = txt(id); break; } }

  m.currency = (settlement ? childTxt(settlement, "InvoiceCurrencyCode") : "") || "EUR";

  // Zahlung
  const pmeans = firstDesc(settlement, "SpecifiedTradeSettlementPaymentMeans");
  if (pmeans) {
    const acc = firstDesc(pmeans, "PayeePartyCreditorFinancialAccount");
    m.payment.iban = acc ? childTxt(acc, "IBANID") : "";
    const inst = firstDesc(pmeans, "PayeeSpecifiedCreditorFinancialInstitution");
    m.payment.bic = inst ? childTxt(inst, "BICID") : "";
  }
  const terms = firstDesc(settlement, "SpecifiedTradePaymentTerms");
  if (terms) {
    m.payment.terms = childTxt(terms, "Description");
    m.dueDate = descTxt(firstDesc(terms, "DueDateDateTime"), "DateTimeString");
  }

  // Positionen
  for (const li of allDesc(tx, "IncludedSupplyChainTradeLineItem")) {
    const prod = firstDesc(li, "SpecifiedTradeProduct");
    const lineAgr = firstDesc(li, "SpecifiedLineTradeAgreement");
    const priceEl = firstDesc(lineAgr, "NetPriceProductTradePrice");
    const delivery = firstDesc(li, "SpecifiedLineTradeDelivery");
    const qtyEl = delivery ? directChild(delivery, "BilledQuantity") : null;
    const lineSet = firstDesc(li, "SpecifiedLineTradeSettlement");
    const tax = firstDesc(lineSet, "ApplicableTradeTax");
    const mon = firstDesc(lineSet, "SpecifiedTradeSettlementLineMonetarySummation");
    m.lines.push({
      name: childTxt(prod, "Name") || "",
      desc: childTxt(prod, "Description") || "",
      qty: qtyEl ? txt(qtyEl) : "",
      unit: qtyEl ? unitLabel(qtyEl.getAttribute("unitCode")) : "",
      unitPrice: priceEl ? childTxt(priceEl, "ChargeAmount") : "",
      net: mon ? childTxt(mon, "LineTotalAmount") : "",
      taxPercent: tax ? childTxt(tax, "RateApplicablePercent") : ""
    });
  }

  // Steueraufschluesselung
  if (settlement) for (const tax of allDesc(settlement, "ApplicableTradeTax")) {
    // nur Header-Ebene (direkte Kinder von settlement)
    if (tax.parentNode !== settlement) continue;
    m.taxBreakdown.push({
      base: childTxt(tax, "BasisAmount"),
      percent: childTxt(tax, "RateApplicablePercent"),
      amount: childTxt(tax, "CalculatedAmount")
    });
  }

  const sum = firstDesc(settlement, "SpecifiedTradeSettlementHeaderMonetarySummation");
  if (sum) {
    m.totals.net = childTxt(sum, "TaxBasisTotalAmount");
    m.totals.tax = childTxt(sum, "TaxTotalAmount");
    m.totals.gross = childTxt(sum, "GrandTotalAmount");
    m.totals.payable = childTxt(sum, "DuePayableAmount");
    m.totals.prepaid = childTxt(sum, "TotalPrepaidAmount");
  }
  return m;
}

/* ---------- Dispatcher ---------- */
function parseXmlString(xmlString) {
  const doc = new DOMParser().parseFromString(xmlString, "application/xml");
  const perr = doc.querySelector("parsererror");
  if (perr) throw new Error("Die Datei ist kein gültiges XML.");
  const root = doc.documentElement;
  const rn = lname(root);
  if (rn === "CrossIndustryInvoice") return parseCII(root);
  if (rn === "Invoice" || rn === "CreditNote") return parseUBL(root);
  throw new Error("Unbekanntes Format. Erkannt wird XRechnung (UBL Invoice) und ZUGFeRD/CII (CrossIndustryInvoice).");
}

/* ZUGFeRD: eingebettete XML aus PDF-Bytes herausziehen (unkomprimierte Faelle). */
function extractXmlFromPdf(bytes) {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  let m = s.match(/<\?xml[\s\S]*?<rsm:CrossIndustryInvoice[\s\S]*?<\/rsm:CrossIndustryInvoice>/);
  if (!m) m = s.match(/<rsm:CrossIndustryInvoice[\s\S]*?<\/rsm:CrossIndustryInvoice>/);
  if (!m) m = s.match(/<\?xml[\s\S]*?<(?:\w+:)?Invoice[\s\S]*?<\/(?:\w+:)?Invoice>/);
  return m ? m[0] : null;
}

/* ---------- Rendering ---------- */
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

function renderInvoice(m) {
  const cur = m.currency;
  const linesRows = m.lines.map((l, i) => `
    <tr>
      <td>${esc(i + 1)}</td>
      <td><div class="ln-name">${esc(l.name) || "&ndash;"}</div>${l.desc && l.desc !== l.name ? `<div class="ln-desc" style="color:var(--faint);font-size:.85rem">${esc(l.desc)}</div>` : ""}</td>
      <td class="num">${esc(fmtNum(l.qty))}${l.unit ? " " + esc(l.unit) : ""}</td>
      <td class="num">${l.unitPrice ? esc(fmtMoney(l.unitPrice, cur)) : ""}</td>
      <td class="num">${l.taxPercent ? esc(fmtNum(l.taxPercent)) + " %" : ""}</td>
      <td class="num">${l.net ? esc(fmtMoney(l.net, cur)) : ""}</td>
    </tr>`).join("");

  const nz = (v) => { const n = Number(String(v).replace(",", ".")); return !Number.isNaN(n) && n !== 0; };
  const taxRows = m.taxBreakdown.filter(t => nz(t.amount) || nz(t.base)).map(t =>
    `<div class="row"><span>USt ${t.percent ? esc(fmtNum(t.percent)) + " %" : ""}${t.base ? " auf " + esc(fmtMoney(t.base, cur)) : ""}</span><b>${esc(fmtMoney(t.amount, cur))}</b></div>`
  ).join("");

  const payable = m.totals.payable || m.totals.gross;

  return `
  <div class="inv">
    <div class="inv-bar">
      <span class="fmt">${esc(m.format)}${m.profile ? " &middot; gelesen" : ""}</span>
      <div class="inv-actions">
        <button class="btn-ghost" id="printBtn" type="button">Drucken / als PDF</button>
        <button class="btn-ghost" id="closeBtn" type="button">Andere Datei</button>
      </div>
    </div>
    <div class="inv-body">
      <div class="inv-head">
        <div>
          <div class="inv-title">${esc(m.typeName)}</div>
          <div class="inv-meta">Nummer <b>${esc(m.invoiceNumber) || "&ndash;"}</b></div>
        </div>
        <div class="inv-meta" style="text-align:right">
          <div>Datum: <b>${esc(fmtDate(m.issueDate)) || "&ndash;"}</b></div>
          ${m.dueDate ? `<div>Fällig: <b>${esc(fmtDate(m.dueDate))}</b></div>` : ""}
        </div>
      </div>

      <div class="parties">
        <div class="party">
          <h4>Rechnungssteller</h4>
          <div class="pname">${esc(m.seller.name) || "&ndash;"}</div>
          ${m.seller.address ? `<address>${esc(m.seller.address)}</address>` : ""}
          ${m.seller.vat ? `<div class="vat">USt-IdNr: ${esc(m.seller.vat)}</div>` : ""}
          ${m.seller.contact ? `<div class="vat">${esc(m.seller.contact)}</div>` : ""}
        </div>
        <div class="party">
          <h4>Rechnungsempfänger</h4>
          <div class="pname">${esc(m.buyer.name) || "&ndash;"}</div>
          ${m.buyer.address ? `<address>${esc(m.buyer.address)}</address>` : ""}
          ${m.buyer.vat ? `<div class="vat">USt-IdNr: ${esc(m.buyer.vat)}</div>` : ""}
        </div>
      </div>

      <div class="inv-table-wrap">
        <table class="lines">
          <thead><tr><th>#</th><th>Position</th><th class="num">Menge</th><th class="num">Einzelpreis</th><th class="num">USt</th><th class="num">Netto</th></tr></thead>
          <tbody>${linesRows || `<tr><td colspan="6" style="color:var(--faint)">Keine Positionen gefunden.</td></tr>`}</tbody>
        </table>
      </div>

      <div class="totals">
        ${m.totals.net ? `<div class="row"><span>Netto gesamt</span><b>${esc(fmtMoney(m.totals.net, cur))}</b></div>` : ""}
        ${taxRows || (m.totals.tax ? `<div class="row"><span>Umsatzsteuer</span><b>${esc(fmtMoney(m.totals.tax, cur))}</b></div>` : "")}
        ${m.totals.prepaid && Number(m.totals.prepaid) > 0 ? `<div class="row"><span>Bereits gezahlt</span><b>&minus;${esc(fmtMoney(m.totals.prepaid, cur))}</b></div>` : ""}
        <div class="row grand"><span>${payable === m.totals.payable && m.totals.prepaid && Number(m.totals.prepaid) > 0 ? "Zahlbetrag" : "Bruttobetrag"}</span><b>${esc(fmtMoney(payable, cur))}</b></div>
      </div>

      ${(m.payment.iban || m.payment.terms || m.notes.length) ? `
      <div class="inv-foot">
        ${(m.payment.iban || m.payment.terms) ? `<div><h4>Zahlung</h4><p>${m.payment.iban ? "IBAN: <span class='mono'>" + esc(m.payment.iban) + "</span>" : ""}${m.payment.bic ? "\nBIC: " + esc(m.payment.bic) : ""}${m.payment.reference ? "\nVerwendungszweck: " + esc(m.payment.reference) : ""}${m.payment.terms ? "\n" + esc(m.payment.terms) : ""}</p></div>` : ""}
        ${m.notes.length ? `<div><h4>Hinweise</h4><p>${esc(m.notes.join("\n\n"))}</p></div>` : ""}
      </div>` : ""}
    </div>
  </div>`;
}

/* ---------- UI-Verdrahtung ---------- */
const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("fileInput");
const resultEl = document.getElementById("result");
const errorBox = document.getElementById("errorBox");

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.hidden = false;
  resultEl.hidden = true;
}
function clearError() { errorBox.hidden = true; }

function showInvoice(model) {
  clearError();
  resultEl.innerHTML = renderInvoice(model);
  resultEl.hidden = false;
  document.getElementById("printBtn").addEventListener("click", () => window.print());
  document.getElementById("closeBtn").addEventListener("click", () => {
    resultEl.hidden = true; resultEl.innerHTML = "";
    document.getElementById("tool").scrollIntoView({ behavior: "smooth" });
  });
  count("view_success", model.format);
  resultEl.scrollIntoView({ behavior: "smooth", block: "start" });
}

function handleFile(file) {
  clearError();
  if (!file) return;
  const name = (file.name || "").toLowerCase();
  const reader = new FileReader();
  reader.onerror = () => showError("Die Datei konnte nicht gelesen werden.");

  if (name.endsWith(".pdf") || file.type === "application/pdf") {
    reader.onload = () => {
      try {
        const xml = extractXmlFromPdf(new Uint8Array(reader.result));
        if (!xml) { showError("In dieser PDF wurde keine eingebettete E-Rechnung gefunden. Bei einigen ZUGFeRD-PDFs ist die XML komprimiert gespeichert. Laden Sie in dem Fall die XML-Datei direkt hoch."); count("pdf_no_xml", name); return; }
        showInvoice(parseXmlString(xml));
      } catch (e) { showError(e.message || "Die eingebettete Rechnung konnte nicht gelesen werden."); }
    };
    reader.readAsArrayBuffer(file);
  } else {
    reader.onload = () => {
      try { showInvoice(parseXmlString(reader.result)); }
      catch (e) { showError(e.message || "Die Datei konnte nicht verarbeitet werden."); count("parse_error", name); }
    };
    reader.readAsText(file, "UTF-8");
  }
}

/* Drag & Drop */
["dragenter", "dragover"].forEach(ev => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add("drag"); }));
["dragleave", "drop"].forEach(ev => dropzone.addEventListener(ev, (e) => { e.preventDefault(); if (ev === "drop" || e.target === dropzone) dropzone.classList.remove("drag"); }));
dropzone.addEventListener("drop", (e) => { const f = e.dataTransfer.files && e.dataTransfer.files[0]; if (f) handleFile(f); });
dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); } });
document.getElementById("browseBtn").addEventListener("click", (e) => { e.stopPropagation(); fileInput.click(); });
fileInput.addEventListener("change", () => { if (fileInput.files[0]) handleFile(fileInput.files[0]); fileInput.value = ""; });

/* Demo */
document.getElementById("demoBtn").addEventListener("click", async () => {
  clearError();
  try {
    const r = await fetch(CONFIG.demoUrl);
    if (!r.ok) throw new Error();
    showInvoice(parseXmlString(await r.text()));
    count("demo", "demo");
  } catch (e) { showError("Beispiel konnte nicht geladen werden."); }
});

/* Pro-Fake-Door: Interesse + E-Mail erfassen (Validierung der Zahlungsbereitschaft) */
const proForm = document.getElementById("proForm");
const proNote = document.getElementById("proNote");
proForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("proEmail").value.trim();
  const btn = document.getElementById("proSubmit");
  if (!email) return;
  btn.disabled = true;
  let ok = false;
  if (CONFIG.signupEndpoint) {
    try {
      const r = await fetch(CONFIG.signupEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ email, source: "pro_waitlist", _subject: "Neue Pro-Vormerkung (E-Rechnungs-Viewer)", _template: "table", _captcha: "false" })
      });
      const j = await r.json().catch(() => ({}));
      ok = r.ok && (j.success === "true" || j.success === true);
    } catch (e) { ok = false; }
  }
  count("pro_signup");
  proNote.textContent = ok ? "Vielen Dank. Wir melden uns, sobald die Funktion verfügbar ist." : "Das hat nicht geklappt. Bitte später erneut versuchen.";
  if (ok) { proNote.classList.add("ok"); proForm.reset(); }
  btn.disabled = false;
});

document.querySelector(".nav-pro").addEventListener("click", () => count("pro_nav_click", "header"));

/* leichte, anonyme Ereigniszaehlung (kein Cookie, keine personenbez. Daten).
   Inkrementiert einen benannten Zaehler per Bild-GET (kein CORS-Preflight). */
function count(event, label) {
  try {
    if (!CONFIG.counterBase) return;
    let key = String(event || "").replace(/[^a-z0-9_]/gi, "").slice(0, 40);
    if (label) { const l = String(label).replace(/[^a-z0-9_]/gi, "").slice(0, 24); if (l) key += "_" + l; }
    if (!key) return;
    const img = new Image();
    img.src = CONFIG.counterBase + "/" + key + "/up?t=" + Date.now();
  } catch (e) {}
}
count("pageview");
