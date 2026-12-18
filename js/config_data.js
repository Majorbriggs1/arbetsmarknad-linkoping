/* ==========================================================================
   CONFIG & DATA LOADER (PapaParse + Lazy-load SSYK-tidsserier + SSYK-nyckel)
   ========================================================================== */

const THEME = {
    teal900: "#003840",
    teal800: "#004f59",
    teal700: "#006672",
    teal500: "#008896",
    slateTeal: "#35626a",
    teal300: "rgba(0, 136, 150, 0.30)",
    tealBorder: "rgba(0, 102, 114, 0.72)",
    yellow500: "#f5c400",
    yellow600: "#c79800",
    compareGray: "#5c6f7b",
    coral: "#c84b31",
    coralLight: "rgba(200, 75, 49, 0.24)",
    green: "#1e7e5a"
};

const REGION_GROUPS = {
    huvud: ["0580"],
    ostergotland: ["0581", "0583", "0584", "0562", "0582", "0561", "0513", "0563", "0560", "0586", "0509", "0512"],
    jamforelse_stader: ["0380", "1880", "1980", "1283", "0680", "2480", "1281"],
    storstader: ["0180", "1480", "1280"],
    aggregat: ["05", "0000"]
};

const AppData = {
    loaded: false,
    yrkenTsLoading: false,
    yrkenTsLoaded: false,
    arbetsgivareLoading: false,
    arbetsgivareLoaded: false,
    tidsserier: [],
    namnare: [],
    arbetslosa: [],
    yrken12m: [],
    anstalldaSsyk3: [],
    sniDagbef: [],
    utbildningAr: [],
    yrkenTidsserier: [],
    arbetsgivare: [],
    yrkesbarometer: [],
    scbPrognoser2040: [],
    scbKomponenter2040: [],
    // Index
    regions: new Map(),
    yrkesomraden: [],
    namnareByRegYear: new Map(),
    latestYearNamnare: new Map(),
    empYears: [],
    empByRegYearOmr: new Map(),   // "0580|2024|Data/IT" -> sum anstallda
    empByRegYearSsyk3: new Map(), // "0580|2024" -> array av { ssyk3, namn, omr, emp }
    sniYears: [],
    sniByRegYearBransch: new Map(), // "0580|2024|Bransch" -> emp
    tsTotalIndex: new Map(),
    tsDetailByReg: new Map(),
    arbByRegOmr: new Map(),
    latestPlatsbankenMonth: "2026-09",
    latestAfMonth: "2026-11"
};

const App = {
    activeTab: "tab-oversikt",
    state: {
        kommun: "0580",
        compare: "NONE",
        yrkesomrade: "Totalt",
        sektor: "Totalt",
        period: "ALL",
        scale: "ABS"
    },

    async init() {
        try {
            this.setLoadingStatus("Läser in tidsserier, befolkning, arbetslöshet & SSYK-underlag…");
            const [tsRows, namnareRows, arbRows, yrken12Rows, empRows, utbArRows, sniRows, ybRows, scbProgRows, scbKompRows] = await Promise.all([
                this.loadCSV("data/data_tidsserier.csv"),
                this.loadCSV("data/data_kommun_namnare.csv"),
                this.loadCSV("data/data_arbetslosa_yrkesomrade.csv"),
                this.loadCSV("data/data_yrken_utbildning_12m.csv"),
                this.loadCSV("data/data_anstallda_yrke_kommun.csv").catch(() => []),
                this.loadCSV("data/data_utbildning_ar.csv").catch(() => []),
                this.loadCSV("data/data_sni_dagbef_kommun.csv").catch(() => []),
                this.loadCSV("data/data_yrkesbarometer.csv").catch(() => []),
                this.loadCSV("data/data_scb_prognoser_2040.csv").catch(() => []),
                this.loadCSV("data/data_scb_komponenter_2040.csv").catch(() => [])
            ]);

            AppData.tidsserier = tsRows;
            AppData.namnare = namnareRows;
            AppData.arbetslosa = arbRows;
            AppData.yrken12m = yrken12Rows;
            AppData.anstalldaSsyk3 = empRows;
            AppData.utbildningAr = utbArRows;
            AppData.sniDagbef = sniRows;
            AppData.yrkesbarometer = ybRows;
            AppData.scbPrognoser2040 = scbProgRows;
            AppData.scbKomponenter2040 = scbKompRows;

            this.setLoadingStatus("Bygger snabba analysindex…");
            this.buildIndexes();
            this.populateDropdowns();
            AppData.loaded = true;

            document.getElementById("headerDataStatus").textContent =
                `Analys & Utredning • Arbetsförmedlingen, Historiska platsannonser t.o.m. ${AppData.latestPlatsbankenMonth} • AF Arbetslösa t.o.m. ${AppData.latestAfMonth} • SCB BAS`;

            this.renderActiveTab();
            document.getElementById("loadingOverlay").classList.add("hidden");
        } catch (err) {
            console.error("Fel vid datainläsning:", err);
            document.getElementById("loadingStatusText").innerHTML =
                `<strong style="color:#c84b31;">Kunde inte läsa CSV-filerna i data/-mappen.</strong><br>` +
                `Kontrollera att du öppnat projektet via <strong>Go Live (Live Server)</strong> i VS Code och att CSV-filerna ligger i <code>data/</code>.<br><small>${err.message || err}</small>`;
        }
    },

    async ensureYrkenTidsserierLoaded() {
        if (AppData.yrkenTsLoaded) return;
        if (AppData.yrkenTsLoading) return;
        AppData.yrkenTsLoading = true;
        try {
            const rows = await this.loadCSV("data/data_yrken_tidsserier.csv");
            for (const r of rows) {
                r.kommun_kod = this.padRegionCode(r.kommun_kod);
                r.ssyk_kod = String(r.ssyk_kod || "").trim().padStart(4, "0");
                r._ads = this.num(r.antal_annonser) || 0;
                r._jobs = this.num(r.lediga_jobb) || 0;
                r._r12Ads = this.num(r.r12_annonser);
                r._r12Jobs = this.num(r.r12_lediga_jobb);
            }
            AppData.yrkenTidsserier = rows;
            AppData.yrkenTsLoaded = true;
        } catch (e) {
            console.warn("Kunde inte ladda data_yrken_tidsserier.csv:", e);
        } finally {
            AppData.yrkenTsLoading = false;
        }
    },

    async ensureArbetsgivareLoaded() {
        if (AppData.arbetsgivareLoaded) return;
        if (AppData.arbetsgivareLoading) return;
        AppData.arbetsgivareLoading = true;
        try {
            const rows = await this.loadCSV("data/data_arbetsgivare.csv");
            for (const r of rows) {
                r.kommun_kod = this.padRegionCode(r.kommun_kod);
                r.period = String(r.period || "").trim();
                r.yrkesomrade = this.normalizeYrkesomrade(r.yrkesomrade || "Totalt");
                r.arbetsgivare = String(r.arbetsgivare || "").trim();
                r.sektor = String(r.sektor || "Övrigt").trim();
                r.sektor_detalj = String(r.sektor_detalj || r.sektor || "Övrigt").trim();
                r._ads = this.num(r.antal_annonser) || 0;
                r._jobs = this.num(r.lediga_jobb) || 0;
            }
            AppData.arbetsgivare = rows;
            AppData.arbetsgivareLoaded = true;
        } catch (e) {
            console.warn("Kunde inte ladda data_arbetsgivare.csv:", e);
        } finally {
            AppData.arbetsgivareLoading = false;
        }
    },

    setLoadingStatus(msg) {
        const el = document.getElementById("loadingStatusText");
        if (el) el.textContent = msg;
    },

    loadCSV(path) {
        return new Promise((resolve, reject) => {
            Papa.parse(path, {
                download: true,
                header: true,
                delimiter: ";",
                skipEmptyLines: true,
                complete: res => resolve(res.data || []),
                error: err => reject(err)
            });
        });
    },

    padRegionCode(raw) {
        if (raw === undefined || raw === null) return "";
        const s = String(raw).trim();
        if (!s) return "";
        if (s === "0" || s === "00" || s === "0000") return "0000";
        if (s === "5" || s === "05") return "05";
        return s.length === 3 ? "0" + s : s;
    },

    num(v) {
        if (v === undefined || v === null || v === "") return null;
        const cleaned = String(v).replace(/[\s\u00a0]/g, "").replace("−", "-").replace(",", ".");
        if (!cleaned || cleaned === ".." || cleaned === ".") return null;
        const n = Number(cleaned);
        return Number.isFinite(n) ? n : null;
    },

    pickCol(row, candidates) {
        if (!row) return undefined;
        for (const k of candidates) {
            if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== "") return row[k];
        }
        const lowerMap = new Map(Object.keys(row).map(k => [k.toLowerCase().trim(), row[k]]));
        for (const k of candidates) {
            const hit = lowerMap.get(k.toLowerCase().trim());
            if (hit !== undefined && hit !== null && String(hit).trim() !== "") return hit;
        }
        return undefined;
    },

    ssykToQualification(ssykRaw) {
        const s = String(ssykRaw || "").trim().padStart(4, "0");
        const d1 = s[0];
        if (d1 === "2") return { level: 4, short: "Eftergymnasial ≥ 3 år", badgeClass: "qual-4" };
        if (d1 === "3") return { level: 3, short: "Eftergymnasial < 3 år (YH/högsk.)", badgeClass: "qual-3" };
        if (d1 === "1") return { level: 4, short: "Chefsyrken (eftergymn. nivå)", badgeClass: "qual-4" };
        if (d1 === "0") return { level: 2, short: "Militära yrken", badgeClass: "qual-2" };
        if (["4", "5", "6", "7", "8"].includes(d1)) return { level: 2, short: "Gymnasial utbildning", badgeClass: "qual-2" };
        if (d1 === "9") return { level: 1, short: "Förgymnasial / kort intro", badgeClass: "qual-1" };
        return { level: 0, short: "Ej klassificerad", badgeClass: "qual-1" };
    },

    normalizeYrkesomrade(raw) {
        const s = String(raw || "").trim();
        if (!s) return "";
        const sl = s.toLowerCase().replace(/\s+/g, " ");
        if (sl === "kropp och skönhetsvård" || sl === "kropp- och skönhetsvård" || sl === "kropps- och skönhetsvård" || sl === "kroppsvård") {
            return "Kropps- och skönhetsvård";
        }
        return s;
    },

    buildIndexes() {
        const omrSet = new Set();
        let maxPbMonth = "";
        let maxAfMonth = "";

        // 1. Nämnare
        for (const r of AppData.namnare) {
            const kod = this.padRegionCode(r.kommun_kod);
            const ar = String(r.ar || "").trim();
            if (!kod || !ar) continue;
            r.kommun_kod = kod;
            r._bef1666 = this.num(r.befolkning_16_66) || this.num(r.befolkning_16_64) || 0;
            r._befTot  = this.num(r.befolkning_totalt) || 0;
            r._dagbef  = this.num(r.sysselsatta_arbetsplats_dagbef) || 0;
            r._nattbef = this.num(r.sysselsatta_bosatta_nattbef) || 0;
            r._pendling = this.num(r.pendlingsnetto) || 0;

            if (r.kommun_namn) AppData.regions.set(kod, r.kommun_namn.trim());
            AppData.namnareByRegYear.set(`${kod}|${ar}`, r);

            const prev = AppData.latestYearNamnare.get(kod);
            if (!prev || ar > String(prev.ar)) {
                AppData.latestYearNamnare.set(kod, r);
            }
        }

        // 2. Tidsserier Platsbanken
        for (const r of AppData.tidsserier) {
            const kod = this.padRegionCode(r.kommun_kod);
            const manad = String(r.manad || "").trim();
            const omr = this.normalizeYrkesomrade(r.yrkesomrade);
            const sek = String(r.sektor || "").trim();
            if (!kod || !manad) continue;

            r.kommun_kod = kod;
            r.yrkesomrade = omr;
            r._ads = this.num(r.antal_annonser) || 0;
            r._jobs = this.num(r.lediga_jobb) || 0;
            r._r12Ads = this.num(r.r12_annonser);
            r._r12Jobs = this.num(r.r12_lediga_jobb);

            if (r.kommun_namn && !AppData.regions.has(kod)) {
                AppData.regions.set(kod, r.kommun_namn.trim());
            }
            if (manad > maxPbMonth) maxPbMonth = manad;

            if (omr === "Totalt" && sek === "Totalt") {
                if (!AppData.tsTotalIndex.has(kod)) AppData.tsTotalIndex.set(kod, []);
                AppData.tsTotalIndex.get(kod).push(r);
            } else if (omr !== "Totalt") {
                if (omr) omrSet.add(omr);
                if (!AppData.tsDetailByReg.has(kod)) AppData.tsDetailByReg.set(kod, []);
                AppData.tsDetailByReg.get(kod).push(r);
            }
        }
        for (const arr of AppData.tsTotalIndex.values()) {
            arr.sort((a, b) => a.manad.localeCompare(b.manad));
        }

        // 3. Inskrivna arbetslösa
        for (const r of AppData.arbetslosa) {
            const kod = this.padRegionCode(r.kommun_kod);
            const manad = String(r.manad || "").trim();
            const omr = this.normalizeYrkesomrade(r.yrkesomrade);
            if (!kod || !manad) continue;
            r.kommun_kod = kod;
            r.yrkesomrade = omr;
            r._arb = this.num(r.inskrivna_arbetslosa) || 0;
            r._r12Arb = this.num(r.r12_arbetslosa);
            if (manad > maxAfMonth) maxAfMonth = manad;

            const key = `${kod}|${omr}`;
            if (!AppData.arbByRegOmr.has(key)) AppData.arbByRegOmr.set(key, []);
            AppData.arbByRegOmr.get(key).push(r);
        }
        for (const arr of AppData.arbByRegOmr.values()) {
            arr.sort((a, b) => a.manad.localeCompare(b.manad));
        }

        // 4. SSYK-4 12m
        for (const r of AppData.yrken12m) {
            const rk = this.pickCol(r, ["kommun_kod", "region_kod", "kommunkod"]);
            const sk = this.pickCol(r, ["ssyk_kod", "ssyk4_kod", "ssyk", "yrkeskod"]);
            const sn = this.pickCol(r, ["yrke_namn", "ssyk_namn", "yrkesbenamning", "yrke"]);
            const om = this.pickCol(r, ["yrkesomrade", "yrkesomrade_namn", "omrade"]);
            const se = this.pickCol(r, ["sektor", "sektor_namn"]);
            const ad = this.pickCol(r, ["antal_annonser", "annonser", "antal_annonser_12m"]);
            const jb = this.pickCol(r, ["lediga_jobb", "antal_lediga_jobb", "lediga_jobb_12m"]);

            r.kommun_kod = this.padRegionCode(rk);
            r._ssyk = sk !== undefined ? String(sk).trim().padStart(4, "0") : "";
            r._yrkeNamn = sn !== undefined ? String(sn).trim() : "";
            r._omr = om !== undefined ? this.normalizeYrkesomrade(om) : "Okänt / ej yrkesbestämt";
            r._sektor = se !== undefined ? String(se).trim() : "Totalt";
            r._ads = this.num(ad) || 0;
            r._jobs = this.num(jb) || 0;
        }

        // 5. Anställda per SSYK-3 (SCB BAS)
        const yearSet = new Set();
        for (const r of AppData.anstalldaSsyk3) {
            const kod = this.padRegionCode(this.pickCol(r, ["kommun_kod", "region_kod", "kommunkod"]));
            const ar = String(this.pickCol(r, ["ar", "tid", "år"]) || "").trim();
            const ssyk3Raw = String(this.pickCol(r, ["ssyk3_kod", "ssyk_kod", "ssyk3", "yrke"]) || "").trim();
            const m3 = ssyk3Raw.match(/(\d{3})/);
            const ssyk3 = m3 ? m3[1] : ssyk3Raw;
            const omr = this.normalizeYrkesomrade(this.pickCol(r, ["yrkesomrade", "yrkesomrade_namn", "omrade"]) || "Övrigt");
            const emp = this.num(this.pickCol(r, ["anstallda_dagbef", "anstallda", "sysselsatta_dagbef", "antal"])) || 0;
            if (!kod || !ar) continue;
            yearSet.add(ar);

            const kOmr = `${kod}|${ar}|${omr}`;
            AppData.empByRegYearOmr.set(kOmr, (AppData.empByRegYearOmr.get(kOmr) || 0) + emp);

            if (/^\d{3}$/.test(ssyk3)) {
                const kRegYr = `${kod}|${ar}`;
                if (!AppData.empByRegYearSsyk3.has(kRegYr)) AppData.empByRegYearSsyk3.set(kRegYr, []);
                AppData.empByRegYearSsyk3.get(kRegYr).push({
                    ssyk3,
                    namn: String(this.pickCol(r, ["ssyk3_namn", "ssyk_namn", "yrkesnamn"]) || ssyk3).trim(),
                    omr,
                    emp
                });
            }
        }
        AppData.empYears = Array.from(yearSet).sort((a, b) => b.localeCompare(a));
        // SNI dagbefolkning index
        const sniYrSet = new Set();
        for (const r of AppData.sniDagbef) {
            const kod = this.padRegionCode(this.pickCol(r, ["kommun_kod", "region_kod", "kommunkod"]));
            const ar = String(this.pickCol(r, ["ar", "tid", "år"]) || "").trim();
            const bransch = String(this.pickCol(r, ["sni_bransch", "bransch", "naringsgren", "näringsgren"]) || "").trim();
            const emp = this.num(this.pickCol(r, ["sysselsatta_dagbef", "anstallda_dagbef", "anstallda", "antal"])) || 0;
            if (!kod || !ar || !bransch) continue;
            sniYrSet.add(ar);
            const k = `${kod}|${ar}|${bransch}`;
            AppData.sniByRegYearBransch.set(k, (AppData.sniByRegYearBransch.get(k) || 0) + emp);
        }
        AppData.sniYears = Array.from(sniYrSet).sort();


        // 6. Utbildningskrav per år
        for (const r of AppData.utbildningAr) {
            r.kommun_kod = this.padRegionCode(this.pickCol(r, ["kommun_kod", "region_kod", "kommunkod"]));
            r.ar = String(this.pickCol(r, ["ar", "tid", "år"]) || "").trim();
            r._omr = String(this.pickCol(r, ["yrkesomrade", "yrkesomrade_namn", "omrade"]) || "Totalt").trim();
            r._sektor = String(this.pickCol(r, ["sektor", "sektor_namn"]) || "Totalt").trim();
            r._utb = String(this.pickCol(r, ["utbildningsniva", "utbildningskrav", "utbildning", "niva"]) || "Ej angivet").trim();
            r._ads = this.num(this.pickCol(r, ["antal_annonser", "annonser"])) || 0;
            r._jobs = this.num(this.pickCol(r, ["lediga_jobb", "antal_lediga_jobb"])) || 0;
        }

        // 7. Yrkesbarometer (AF, 5 år)
        for (const r of AppData.yrkesbarometer) {
            r.region_kod = this.padRegionCode(r.region_kod);
            r.yrkesomrade = this.normalizeYrkesomrade(r.yrkesomrade);
            r.ssyk_kod = String(r.ssyk_kod || "").trim().padStart(4, "0");
            r.yrke_namn = String(r.yrke_namn || "").trim();
            r.prognos_5_ar = String(r.prognos_5_ar || "").trim();
            r.jobbmojligheter_nulage = String(r.jobbmojligheter_nulage || "").trim();
            r.rekryteringslage = String(r.rekryteringslage || "").trim();
        }

        // 8. SCB Prognoser 2040
        for (const r of AppData.scbPrognoser2040) {
            r.region_kod = this.padRegionCode(r.region_kod);
            r.primart_yrkesomrade = this.normalizeYrkesomrade(r.primart_yrkesomrade);
            r._tillg23 = this.num(r.tillgang_2023) || 0;
            r._efter23 = this.num(r.efterfragan_2023) || 0;
            r._tillg40 = this.num(r.tillgang_2040) || 0;
            r._efter40 = this.num(r.efterfragan_2040) || 0;
            r._balansPct = this.num(r.balanstal_2040_pct);
            r._tillgPct = this.num(r.tillgang_forandring_2023_2040_pct);
            r._efterPct = this.num(r.efterfragan_forandring_2023_2040_pct);
            r.bedomning_2040 = String(r.bedomning_2040 || "").trim();
        }

        // 9. SCB Komponenter 2040
        for (const r of AppData.scbKomponenter2040) {
            r.region_kod = this.padRegionCode(r.region_kod);
            r.primart_yrkesomrade = this.normalizeYrkesomrade(r.primart_yrkesomrade);
            r._t23 = this.num(r.tillgang_2023) || 0;
            r._exam = this.num(r.tillgang_examination) || 0;
            r._flytt = this.num(r.tillgang_inrikes_flyttnetto) || 0;
            r._migr = this.num(r.tillgang_migrationsnetto) || 0;
            r._vidare = this.num(r.tillgang_vidareutbildning) || 0;
            r._lamnar = this.num(r.tillgang_lamnar_arbetskraften) || 0;
            r._ovrig = this.num(r.tillgang_ovrig_avrundning) || 0;
            r._t40 = this.num(r.tillgang_2040) || 0;
            r._e23 = this.num(r.efterfragan_2023) || 0;
            r._eNar = this.num(r.efterfragan_naringsgren_antal) || 0;
            r._eYrke = this.num(r.efterfragan_yrkesstruktur_antal) || 0;
            r._eUtb = this.num(r.efterfragan_utbildningsvaxling_antal) || 0;
            r._eSams = this.num(r.efterfragan_samspelseffekt_antal) || 0;
            r._e40 = this.num(r.efterfragan_2040) || 0;
            r._balansPct = this.num(r.balanstal_2040_pct);
        }

        AppData.yrkesomraden = Array.from(omrSet).sort((a, b) => {
            if (a.toLowerCase().includes("okänt")) return 1;
            if (b.toLowerCase().includes("okänt")) return -1;
            return a.localeCompare(b, "sv");
        });
        if (maxPbMonth) AppData.latestPlatsbankenMonth = maxPbMonth;
        if (maxAfMonth) AppData.latestAfMonth = maxAfMonth;
    },

    getRegionName(kod) {
        return AppData.regions.get(kod) || kod;
    },

    getDenominator(kod, yearOrMonth) {
        const yr = String(yearOrMonth || "").slice(0, 4);
        return AppData.namnareByRegYear.get(`${kod}|${yr}`) || AppData.latestYearNamnare.get(kod) || null;
    },

    scaleValue(val, kod, yearOrMonth, scaleMode) {
        if (val === null || val === undefined) return null;
        if (scaleMode === "ABS") return val;
        const den = this.getDenominator(kod, yearOrMonth);
        if (!den) return null;
        if (scaleMode === "PER1000_INV") {
            return den._bef1666 > 0 ? +(val / (den._bef1666 / 1000)).toFixed(2) : null;
        }
        if (scaleMode === "PER1000_DAG") {
            return den._dagbef > 0 ? +(val / (den._dagbef / 1000)).toFixed(2) : null;
        }
        return val;
    },

    getScaleUnitLabel(scaleMode) {
        if (scaleMode === "PER1000_INV") return "per 1 000 inv (16–66 år)";
        if (scaleMode === "PER1000_DAG") return "per 1 000 sysselsatta (dagbef.)";
        return "antal";
    },

    buildSeriesFor(kod, yrkesomrade, sektor, periodMode, scaleMode) {
        const monthMap = new Map();
        const isPrecomputedTotal = (yrkesomrade === "Totalt" && sektor === "Totalt");

        if (isPrecomputedTotal) {
            const rows = AppData.tsTotalIndex.get(kod) || [];
            for (const r of rows) {
                monthMap.set(r.manad, {
                    ads: r._ads,
                    jobs: r._jobs,
                    r12Ads: r._r12Ads,
                    r12Jobs: r._r12Jobs
                });
            }
        } else {
            const detailRows = AppData.tsDetailByReg.get(kod) || [];
            const allMonths = (AppData.tsTotalIndex.get(kod) || [])
                .map(r => r.manad)
                .filter(m => m >= "2020-01");
            for (const m of allMonths) {
                monthMap.set(m, { ads: 0, jobs: 0, r12Ads: null, r12Jobs: null });
            }
            for (const r of detailRows) {
                if (yrkesomrade !== "Totalt" && r.yrkesomrade !== yrkesomrade) continue;
                if (sektor !== "Totalt" && r.sektor !== sektor) continue;
                const slot = monthMap.get(r.manad);
                if (slot) {
                    slot.ads += r._ads;
                    slot.jobs += r._jobs;
                }
            }
        }

        const sortedMonths = Array.from(monthMap.keys()).sort();
        const rawAds = sortedMonths.map(m => monthMap.get(m).ads);
        const rawJobs = sortedMonths.map(m => monthMap.get(m).jobs);

        const calcR12 = arr => arr.map((_, idx) => {
            if (idx < 11) return null;
            let s = 0;
            for (let k = idx - 11; k <= idx; k++) s += arr[k];
            return +(s / 12).toFixed(1);
        });

        const rawR12Ads = isPrecomputedTotal ? sortedMonths.map(m => monthMap.get(m).r12Ads) : calcR12(rawAds);
        const rawR12Jobs = isPrecomputedTotal ? sortedMonths.map(m => monthMap.get(m).r12Jobs) : calcR12(rawJobs);

        const scaledAds = sortedMonths.map((m, i) => this.scaleValue(rawAds[i], kod, m, scaleMode));
        const scaledJobs = sortedMonths.map((m, i) => this.scaleValue(rawJobs[i], kod, m, scaleMode));
        const scaledR12Ads = sortedMonths.map((m, i) => this.scaleValue(rawR12Ads[i], kod, m, scaleMode));
        const scaledR12Jobs = sortedMonths.map((m, i) => this.scaleValue(rawR12Jobs[i], kod, m, scaleMode));

        let startIdx = 0;
        if (periodMode === "2020") {
            const idx20 = sortedMonths.findIndex(m => m >= "2020-01");
            if (idx20 >= 0) startIdx = idx20;
        } else if (periodMode === "36M") {
            startIdx = Math.max(0, sortedMonths.length - 36);
        } else if (periodMode === "24M") {
            startIdx = Math.max(0, sortedMonths.length - 24);
        }

        return {
            kod,
            namn: this.getRegionName(kod),
            months: sortedMonths.slice(startIdx),
            ads: scaledAds.slice(startIdx),
            jobs: scaledJobs.slice(startIdx),
            r12Ads: scaledR12Ads.slice(startIdx),
            r12Jobs: scaledR12Jobs.slice(startIdx),
            allMonths: sortedMonths,
            rawAdsFull: rawAds,
            rawJobsFull: rawJobs,
            rawR12AdsFull: rawR12Ads,
            rawR12JobsFull: rawR12Jobs
        };
    },

    populateDropdowns() {
        const selKommun = document.getElementById("selKommun");
        const selCompare = document.getElementById("selCompare");

        const buildRegionOptions = (includeNone) => {
            const frag = document.createDocumentFragment();
            if (includeNone) {
                const noneOpt = document.createElement("option");
                noneOpt.value = "NONE";
                noneOpt.textContent = "Ingen jämförelselinje";
                frag.appendChild(noneOpt);
            }

            const groups = [
                { label: "Huvudkommun", codes: REGION_GROUPS.huvud },
                { label: "Län & Riket", codes: REGION_GROUPS.aggregat },
                { label: "Övriga kommuner i Östergötland", codes: REGION_GROUPS.ostergotland },
                { label: "Jämförbara större städer (Topp 12)", codes: REGION_GROUPS.jamforelse_stader },
                { label: "Storstäder", codes: REGION_GROUPS.storstader }
            ];

            for (const g of groups) {
                const avail = g.codes.filter(c => AppData.regions.has(c));
                if (!avail.length) continue;
                const optg = document.createElement("optgroup");
                optg.label = g.label;
                for (const c of avail) {
                    const opt = document.createElement("option");
                    opt.value = c;
                    opt.textContent = c.length === 4 && c !== "0000"
                        ? `${this.getRegionName(c)} (${c})`
                        : this.getRegionName(c);
                    optg.appendChild(opt);
                }
                frag.appendChild(optg);
            }
            return frag;
        };

        selKommun.innerHTML = "";
        selKommun.appendChild(buildRegionOptions(false));
        selKommun.value = "0580";

        selCompare.innerHTML = "";
        selCompare.appendChild(buildRegionOptions(true));
        selCompare.value = "NONE";

        this.buildFieldDropdown();
        if (window.Tab4) Tab4.populateControls();
    },

    buildFieldDropdown() {
        const menu = document.getElementById("menuYrkesomrade");
        const hiddenSel = document.getElementById("selYrkesomrade");
        if (!menu || !hiddenSel) return;

        hiddenSel.innerHTML = `<option value="Totalt" selected>Alla yrkesområden (Totalt)</option>`;
        for (const omr of AppData.yrkesomraden) {
            const opt = document.createElement("option");
            opt.value = omr;
            opt.textContent = omr;
            hiddenSel.appendChild(opt);
        }

        let html = `<div class="custom-dd-item full-span ${this.state.yrkesomrade === "Totalt" ? "active" : ""}" data-val="Totalt" onclick="App.selectField('Totalt')">Alla yrkesområden (Totalt)</div>`;
        for (const omr of AppData.yrkesomraden) {
            const act = this.state.yrkesomrade === omr ? "active" : "";
            const esc = omr.replace(/"/g, "&quot;");
            html += `<div class="custom-dd-item ${act}" data-val="${esc}" onclick="App.selectField(this.dataset.val)">${omr}</div>`;
        }
        menu.innerHTML = html;
        document.getElementById("txtYrkesomrade").textContent =
            this.state.yrkesomrade === "Totalt" ? "Alla yrkesområden (Totalt)" : this.state.yrkesomrade;
    },

    toggleFieldDropdown(ev) {
        ev.stopPropagation();
        const menu = document.getElementById("menuYrkesomrade");
        const btn = document.getElementById("btnYrkesomrade");
        const willOpen = !menu.classList.contains("open");
        menu.classList.toggle("open", willOpen);
        btn.setAttribute("aria-expanded", String(willOpen));
    },

    selectField(val) {
        this.state.yrkesomrade = val;
        if (window.Tab4) Tab4.selectedSsyk = "";
        document.getElementById("selYrkesomrade").value = val;
        document.getElementById("txtYrkesomrade").textContent =
            val === "Totalt" ? "Alla yrkesområden (Totalt)" : val;
        document.querySelectorAll("#menuYrkesomrade .custom-dd-item").forEach(el => {
            el.classList.toggle("active", el.dataset.val === val);
        });
        document.getElementById("menuYrkesomrade").classList.remove("open");
        document.getElementById("btnYrkesomrade").setAttribute("aria-expanded", "false");
        this.onFilterChange();
    },

    readFiltersFromDOM() {
        this.state.kommun = document.getElementById("selKommun").value;
        this.state.compare = document.getElementById("selCompare").value;
        this.state.sektor = document.getElementById("selSektor").value;
        this.state.period = document.getElementById("selPeriod").value;
        this.state.scale = document.getElementById("selScale").value;
    },

    onFilterChange() {
        this.readFiltersFromDOM();
        if (!AppData.loaded) return;
        this.renderActiveTab();
    },

    resetFilters() {
        document.getElementById("selKommun").value = "0580";
        document.getElementById("selCompare").value = "NONE";
        this.state.yrkesomrade = "Totalt";
        this.buildFieldDropdown();
        document.getElementById("selSektor").value = "Totalt";
        document.getElementById("selPeriod").value = "ALL";
        document.getElementById("selScale").value = "ABS";
        if (window.Tab1) Tab1.closeKpiModal();
        this.onFilterChange();
    },

    async openTab(tabId, btnEl) {
        document.querySelectorAll(".tab-content").forEach(el => el.classList.remove("active"));
        document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
        const target = document.getElementById(tabId);
        if (target) target.classList.add("active");
        if (btnEl) btnEl.classList.add("active");
        this.activeTab = tabId;

        if (tabId === "tab-yrken" && !AppData.yrkenTsLoaded) {
            await this.ensureYrkenTidsserierLoaded();
        }
        if (tabId === "tab-arbetsgivare" && !AppData.arbetsgivareLoaded) {
            await this.ensureArbetsgivareLoaded();
        }
        if (AppData.loaded) this.renderActiveTab();
    },

    updateGlobalFilterVisibility(tabId) {
        // På Flik 2 styr bara Huvudkommun; på Flik 3 styr inte Sektor.
        const map = {
            "tab-oversikt": { selCompare: true, btnYrkesomrade: true, selSektor: true, selPeriod: true, selScale: true },
            "tab-profil":   { selCompare: false, btnYrkesomrade: false, selSektor: false, selPeriod: false, selScale: false },
            "tab-matchning":{ selCompare: true, btnYrkesomrade: true, selSektor: false, selPeriod: true, selScale: true },
            "tab-yrken":    { selCompare: false, btnYrkesomrade: true, selSektor: false, selPeriod: true, selScale: true },
            "tab-arbetsgivare": { selCompare: false, btnYrkesomrade: true, selSektor: false, selPeriod: false, selScale: false },
            "tab-framtid":  { selCompare: false, btnYrkesomrade: true, selSektor: false, selPeriod: false, selScale: false }
        };
        const cfg = map[tabId] || map["tab-oversikt"];
        for (const [elId, active] of Object.entries(cfg)) {
            const el = document.getElementById(elId);
            const grp = el ? el.closest(".control-group") : null;
            if (grp) {
                grp.classList.toggle("filter-inactive", !active);
                grp.title = active ? "" : "Ej aktiv i vald flik";
            }
        }
    },

    renderActiveTab() {
        this.updateGlobalFilterVisibility(this.activeTab);
        if (this.activeTab === "tab-oversikt" && window.Tab1) Tab1.render();
        if (this.activeTab === "tab-profil" && window.Tab2) Tab2.render();
        if (this.activeTab === "tab-matchning" && window.Tab3) Tab3.render();
        if (this.activeTab === "tab-yrken" && window.Tab4) Tab4.render();
        if (this.activeTab === "tab-arbetsgivare" && window.Tab5) Tab5.render();
        if (this.activeTab === "tab-framtid" && window.Tab6) Tab6.render();
    }
};

document.addEventListener("click", () => {
    const menu = document.getElementById("menuYrkesomrade");
    if (menu && menu.classList.contains("open")) {
        menu.classList.remove("open");
        document.getElementById("btnYrkesomrade")?.setAttribute("aria-expanded", "false");
    }
});

window.addEventListener("DOMContentLoaded", () => App.init());
