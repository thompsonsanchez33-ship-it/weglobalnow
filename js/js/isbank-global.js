/* Isbank Global - Global Banking Client & Core Engine (js/isbank-global.js) */
(function (global) {
  "use strict";

  const BANK_META = {
    name: "Isbank Global",
    email: "support@isbglobal.online",
    phone: "+90 533 879 81 54",
    addressLine1: "Jan Kowalski",
    addressLine2: "ul. Marszałkowska 7/15",
    addressLine3: "00-380 Warsaw",
    country: "POLAND",
    swift: "ISBKPLPWXXX",
    routing: "026073150"
  };

  const ADMIN_DEFAULTS = {
    username: "Isbank.110011",
    passwordHashOrValue: "Chilee.isbank.111@"
  };

  const memoryStore = new Map();
  let supabaseClient = null;
  let cloudConfig = { url: "", anonKey: "" };

  function safeGet(key) {
    try {
      if (global.localStorage) {
        const val = global.localStorage.getItem(key);
        if (val !== null) return val;
      }
    } catch (_) {}
    return memoryStore.has(key) ? memoryStore.get(key) : null;
  }

  function safeSet(key, value) {
    const str = String(value);
    memoryStore.set(key, str);
    try {
      if (global.localStorage) {
        global.localStorage.setItem(key, str);
        return true;
      }
    } catch (_) {}
    return false;
  }

  function configureCloud(url, anonKey) {
    cloudConfig = {
      url: String(url || "").trim(),
      anonKey: String(anonKey || "").trim()
    };
    safeSet("isbank_cloud_config_v1", JSON.stringify(cloudConfig));

    if (cloudConfig.url && cloudConfig.anonKey && global.supabase && typeof global.supabase.createClient === "function") {
      try {
        supabaseClient = global.supabase.createClient(cloudConfig.url, cloudConfig.anonKey, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true
          }
        });
        return true;
      } catch (err) {
        console.warn("Supabase init fallback to local/cloud REST:", err);
      }
    }
    supabaseClient = null;
    return false;
  }

  function getSavedCloudConfig() {
    if (cloudConfig.url && cloudConfig.anonKey) return cloudConfig;
    try {
      const parsed = JSON.parse(safeGet("isbank_cloud_config_v1") || "{}");
      if (parsed && parsed.url && parsed.anonKey) {
        cloudConfig = { url: String(parsed.url), anonKey: String(parsed.anonKey) };
      }
    } catch (_) {}
    return cloudConfig;
  }

  function isCloudReady() {
    const cfg = getSavedCloudConfig();
    return Boolean(cfg.url && cfg.anonKey);
  }

  async function cloudRequest(table, method, queryOrBody, extraHeaders) {
    const cfg = getSavedCloudConfig();
    if (!cfg.url || !cfg.anonKey) {
      throw new Error("Cloud database not configured yet.");
    }
    const baseUrl = cfg.url.replace(/\/+$/, "");
    const isQuery = typeof queryOrBody === "string";
    const endpoint = isQuery
      ? `${baseUrl}/rest/v1/${table}?${queryOrBody}`
      : `${baseUrl}/rest/v1/${table}`;

    const headers = Object.assign(
      {
        apikey: cfg.anonKey,
        Authorization: `Bearer ${cfg.anonKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation"
      },
      extraHeaders || {}
    );

    const res = await fetch(endpoint, {
      method: method || "GET",
      headers,
      body: isQuery || !queryOrBody ? undefined : JSON.stringify(queryOrBody)
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Cloud sync error (${res.status}): ${text || res.statusText}`);
    }

    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      return await res.json();
    }
    return null;
  }

  function generate12DigitAccountNumber(seedStr) {
    let digits = "";
    const seed = String(seedStr || "");
    for (let i = 0; i < seed.length && digits.length < 12; i++) {
      const code = seed.charCodeAt(i);
      digits += String((code * 7 + i * 3) % 10);
    }
    while (digits.length < 12) {
      const randByte =
        global.crypto && typeof global.crypto.getRandomValues === "function"
          ? global.crypto.getRandomValues(new Uint32Array(1))[0] % 10
          : Math.floor(Math.random() * 10);
      digits += String(randByte);
    }
    if (digits.startsWith("0")) {
      digits = "8" + digits.slice(1);
    }
    return digits.slice(0, 12);
  }

  function normalizeClearanceStages(rawStages) {
    const stages = [];
    for (let i = 0; i < 4; i++) {
      const item = Array.isArray(rawStages) && rawStages[i] ? rawStages[i] : {};
      const digitsOnly = String(item.code || item.digits || "").replace(/\D/g, "").slice(0, 8);
      stages.push({
        id: i + 1,
        label: String(item.label || item.writeup || `Clearance Stage ${i + 1}`).trim(),
        code: digitsOnly || "0000"
      });
    }
    return stages;
  }

  function validateSequentialClearance(stages, enteredDigitsArray) {
    const normalized = normalizeClearanceStages(stages);
    const entered = Array.isArray(enteredDigitsArray) ? enteredDigitsArray : [];
    for (let i = 0; i < 4; i++) {
      const expected = String(normalized[i].code || "").trim();
      const actual = String(entered[i] || "").trim();
      if (!actual) {
        return {
          valid: false,
          failedStage: i + 1,
          message: `Stage ${i + 1} (${normalized[i].label}) code is required.`
        };
      }
      if (actual !== expected) {
        return {
          valid: false,
          failedStage: i + 1,
          message: `Invalid security code on Stage ${i + 1} (${normalized[i].label}). Please verify digits in sequence.`
        };
      }
    }
    return { valid: true, failedStage: null, message: "All 4 sequential clearance codes verified." };
  }

  function formatMoney(amount, currency) {
    const num = Number(amount);
    const safeNum = Number.isFinite(num) ? num : 0;
    const curr = currency || "USD";
    try {
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: curr,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }).format(safeNum);
    } catch (_) {
      return `${curr} ${safeNum.toFixed(2)}`;
    }
  }

  function downloadCustomReceiptPDF(tx, user) {
    const receiptId = tx && (tx.id || tx.reference) ? String(tx.id || tx.reference) : `IBG-${Date.now()}`;
    const txDate = tx && tx.date ? String(tx.date) : new Date().toISOString();
    const txType = tx && tx.type ? String(tx.type) : "TRANSFER";
    const txDesc = tx && (tx.description || tx.narration) ? String(tx.description || tx.narration) : "Banking Settlement";
    const txAmount = Number(tx && tx.amount ? tx.amount : 0);
    const txCurr = tx && tx.currency ? String(tx.currency) : "USD";
    const clientName = user && user.fullName ? String(user.fullName) : "Account Holder";
    const clientAcct = user && user.accountNumber ? String(user.accountNumber) : "000000000000";

    const jsPDFCtor =
      (global.jspdf && global.jspdf.jsPDF) ||
      global.jsPDF ||
      null;

    if (jsPDFCtor) {
      try {
        const doc = new jsPDFCtor({ orientation: "portrait", unit: "mm", format: "a4" });
        doc.setFillColor(11, 19, 43);
        doc.rect(0, 0, 210, 38, "F");
        doc.setFillColor(212, 175, 55);
        doc.rect(0, 38, 210, 2, "F");

        doc.setTextColor(212, 175, 55);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(18);
        doc.text(BANK_META.name.toUpperCase(), 16, 17);

        doc.setTextColor(235, 240, 250);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9);
        doc.text("OFFICIAL ELECTRONIC TRANSACTION RECEIPT", 16, 25);
        doc.text(`Email: ${BANK_META.email} | Tel: ${BANK_META.phone}`, 16, 31);

        doc.setTextColor(20, 25, 35);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        doc.text("INSTITUTIONAL HEADQUARTERS", 16, 52);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(10);
        doc.text(BANK_META.addressLine1, 16, 58);
        doc.text(BANK_META.addressLine2, 16, 63);
        doc.text(`${BANK_META.addressLine3}, ${BANK_META.country}`, 16, 68);
        doc.text(`SWIFT/BIC: ${BANK_META.swift}`, 16, 73);

        doc.setDrawColor(212, 175, 55);
        doc.line(16, 80, 194, 80);

        const rows = [
          ["Receipt Reference", receiptId],
          ["Account Holder", clientName],
          ["12-Digit Account No.", clientAcct],
          ["Transaction Type", txType],
          ["Amount", `${txAmount >= 0 ? "+" : ""}${txAmount.toFixed(2)} ${txCurr}`],
          ["Date & Time", txDate],
          ["Narration / Description", txDesc],
          ["Status", tx && tx.status ? String(tx.status) : "COMPLETED"]
        ];

        let y = 90;
        rows.forEach(([label, val]) => {
          doc.setFont("helvetica", "bold");
          doc.setTextColor(60, 70, 88);
          doc.text(`${label}:`, 16, y);
          doc.setFont("helvetica", "normal");
          doc.setTextColor(15, 20, 30);
          doc.text(String(val), 74, y);
          y += 9;
        });

        doc.setFontSize(8.5);
        doc.setTextColor(100, 110, 125);
        doc.text(
          "Generated electronically by Isbank Global. Keep this receipt for your financial records.",
          16,
          y + 12
        );

        doc.save(`Isbank_Global_Receipt_${receiptId}.pdf`);
        return { ok: true, format: "pdf" };
      } catch (pdfErr) {
        console.warn("jsPDF generation fallback triggered:", pdfErr);
      }
    }

    // Fallback text/html download if CDN script is unreachable
    const fallbackContent = [
      `${BANK_META.name.toUpperCase()} — OFFICIAL TRANSACTION RECEIPT`,
      `Address: ${BANK_META.addressLine1}, ${BANK_META.addressLine2}, ${BANK_META.addressLine3}, ${BANK_META.country}`,
      `Contact: ${BANK_META.email} | ${BANK_META.phone}`,
      `------------------------------------------------------------`,
      `Receipt ID: ${receiptId}`,
      `Account Holder: ${clientName}`,
      `Account Number (12-digit): ${clientAcct}`,
      `Type: ${txType}`,
      `Amount: ${txAmount.toFixed(2)} ${txCurr}`,
      `Date & Time: ${txDate}`,
      `Description / Narration: ${txDesc}`,
      `Status: ${tx && tx.status ? tx.status : "COMPLETED"}`
    ].join("\n");

    const blob = new Blob([fallbackContent], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Isbank_Global_Receipt_${receiptId}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return { ok: true, format: "txt-fallback" };
  }

  function isAdminRoute() {
    const path = String(global.location && global.location.pathname ? global.location.pathname : "");
    const hash = String(global.location && global.location.hash ? global.location.hash : "");
    return /^\/admin(\/|$)/i.test(path) || /^#\/?admin(\/|$)/i.test(hash);
  }

  global.IsbankGlobalEngine = {
    BANK_META,
    ADMIN_DEFAULTS,
    safeGet,
    safeSet,
    configureCloud,
    getSavedCloudConfig,
    isCloudReady,
    cloudRequest,
    getSupabaseClient: function () {
      return supabaseClient;
    },
    generate12DigitAccountNumber,
    normalizeClearanceStages,
    validateSequentialClearance,
    formatMoney,
    downloadCustomReceiptPDF,
    isAdminRoute
  };
})(typeof window !== "undefined" ? window : globalThis);
