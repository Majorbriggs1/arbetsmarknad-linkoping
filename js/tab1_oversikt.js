/* ==========================================================================
   FLIK 1: ÖVERSIKT & KONJUNKTUR (2016–2026)
   - Transparent och omställningsbart intensitets-KPI som följer valt nämnare
   - Lugn teal-/skifferskala på efterfråge-/strukturkort, korall på arbetslöshet
   - Kompakt popup-minigraf med tydlig metodnotis om täljare, nämnare & pendling
   ========================================================================== */

const Tab1 = {
    jobsChart: null,
    adsChart: null,
    kpiModalChart: null,
    lastTopFields: [],
    lastTopOccupations: [],
    lastPrimarySeries: null,
    lastCompareSeries: null,
    activeModalType: null,
    modalDenomOverride: null,

    fmtInt(v) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return Math.round(v).toLocaleString("sv-SE");
    },

    fmtDec(v, d = 1) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return Number(v).toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d });
    },

    fmtPctBadge(pct, invertColor = false) {
        if (pct === null || pct === undefined || !Number.isFinite(pct)) {
            return `<span class="trend-flat">–</span>`;
        }
        const sign = pct > 0 ? "+" : "";
        let cls = "trend-flat";
        if (Math.abs(pct) >= 0.2) {
            const good = invertColor ? pct < 0 : pct > 0;
            cls = good ? "trend-up" : "trend-down";
        }
        return `<span class="${cls}">${sign}${this.fmtDec(pct, 1)} %</span>`;
    },

    getIntensityMode() {
        const s = App.state.scale;
        return s === "PER1000_INV" ? "PER1000_INV" : "PER1000_DAG";
    },

    render() {
        const st = App.state;
        const effectiveSektor = st.sektor === "SPLIT" ? "Totalt" : st.sektor;

        const sPrimary = App.buildSeriesFor(st.kommun, st.yrkesomrade, effectiveSektor, st.period, st.scale);
        const sCompare = st.compare !== "NONE"
            ? App.buildSeriesFor(st.compare, st.yrkesomrade, effectiveSektor, st.period, st.scale)
            : null;

        this.lastPrimarySeries = sPrimary;
        this.lastCompareSeries = sCompare;

        this.renderKPIs(sPrimary);
        this.renderMainCharts(sPrimary, sCompare);
        this.renderGuideAndFootnotes(sPrimary, sCompare);
        this.renderBottomTables();
    },

    renderKPIs(s) {
        const st = App.state;
        const sumSlice = (arr, from, to) => arr.slice(from, to).reduce((a, b) => a + (b || 0), 0);
        const n = s.rawJobsFull.length;

        const jobs12 = sumSlice(s.rawJobsFull, Math.max(0, n - 12), n);
        const jobsPrev12 = n >= 24 ? sumSlice(s.rawJobsFull, n - 24, n - 12) : null;
        const jobsYoY = (jobsPrev12 && jobsPrev12 > 0) ? ((jobs12 - jobsPrev12) / jobsPrev12) * 100 : null;

        const ads12 = sumSlice(s.rawAdsFull, Math.max(0, n - 12), n);
        const adsPrev12 = n >= 24 ? sumSlice(s.rawAdsFull, n - 24, n - 12) : null;
        const adsYoY = (adsPrev12 && adsPrev12 > 0) ? ((ads12 - adsPrev12) / adsPrev12) * 100 : null;

        const sPriv = App.buildSeriesFor(st.kommun, st.yrkesomrade, "Privat", "24M", "ABS");
        const sOff  = App.buildSeriesFor(st.kommun, st.yrkesomrade, "Offentlig", "24M", "ABS");
        const priv12 = sumSlice(sPriv.rawJobsFull, Math.max(0, sPriv.rawJobsFull.length - 12), sPriv.rawJobsFull.length);
        const off12  = sumSlice(sOff.rawJobsFull, Math.max(0, sOff.rawJobsFull.length - 12), sOff.rawJobsFull.length);
        const privShare = (priv12 + off12) > 0 ? (priv12 / (priv12 + off12)) * 100 : null;

        const latestMonth = s.allMonths[s.allMonths.length - 1] || AppData.latestPlatsbankenMonth;
        const den = App.getDenominator(st.kommun, latestMonth);
        const intMode = this.getIntensityMode();
        const useInv = intMode === "PER1000_INV";

        const denomVal = den ? (useInv ? den._bef1666 : den._dagbef) : 0;
        const intensityVal = (denomVal > 0) ? (jobs12 / (denomVal / 1000)) : null;
        const intensityLabel = useInv ? "Jobb / 1 000 inv (16–66)" : "Jobb / 1 000 sysselsatta";
        const intensitySub = den
            ? (useInv
                ? `Nämnare: ${this.fmtInt(den._bef1666)} bosatta (16–66 år)`
                : `Nämnare: ${this.fmtInt(den._dagbef)} dagbefolkning`)
            : "–";

        const arbRows = AppData.arbByRegOmr.get(`${st.kommun}|${st.yrkesomrade}`) || [];
        const latestArb = arbRows.length ? arbRows[arbRows.length - 1] : null;
        const prev12Arb = arbRows.length >= 13 ? arbRows[arbRows.length - 13] : null;
        const arbYoY = (latestArb && prev12Arb && prev12Arb._arb > 0)
            ? ((latestArb._arb - prev12Arb._arb) / prev12Arb._arb) * 100
            : null;

        document.getElementById("kpiContainer").innerHTML = `
            <div class="stat-box accent-dark" onclick="Tab1.openKpiModal('jobs5y')" title="Klicka för årsvis utveckling av lediga jobb">
                <div class="stat-top-row">
                    <span class="stat-label">Lediga jobb (12 mån)</span>
                    <span class="stat-hint">📈 Årsvis</span>
                </div>
                <div class="stat-value">${this.fmtInt(jobs12)}</div>
                <div class="stat-sub">${this.fmtPctBadge(jobsYoY)} jmf föreg. 12 mån</div>
            </div>

            <div class="stat-box accent-teal" onclick="Tab1.openKpiModal('ads5y')" title="Klicka för årsvis utveckling av annonser">
                <div class="stat-top-row">
                    <span class="stat-label">Annonser (12 mån)</span>
                    <span class="stat-hint">📈 Årsvis</span>
                </div>
                <div class="stat-value">${this.fmtInt(ads12)}</div>
                <div class="stat-sub">${this.fmtPctBadge(adsYoY)} jmf föreg. 12 mån</div>
            </div>

            <div class="stat-box accent-slate" onclick="Tab1.openKpiModal('sectorMix')" title="Klicka för Privat vs Offentlig sektor över tid">
                <div class="stat-top-row">
                    <span class="stat-label">Privat / Offentlig</span>
                    <span class="stat-hint">⚖️ Sektor</span>
                </div>
                <div class="stat-value">${privShare !== null ? this.fmtDec(privShare, 0) + " % privat" : "–"}</div>
                <div class="stat-sub">Offentlig: ${privShare !== null ? this.fmtDec(100 - privShare, 0) + " %" : "–"} (${this.fmtInt(off12)} jobb)</div>
            </div>

            <div class="stat-box accent-light" onclick="Tab1.openKpiModal('rankIntensity')" title="Klicka för att jämföra rekryteringsintensitet mot Topp 12-kommunerna">
                <div class="stat-top-row">
                    <span class="stat-label">${intensityLabel}</span>
                    <span class="stat-hint">📊 Jämför</span>
                </div>
                <div class="stat-value">${this.fmtDec(intensityVal, 1)}</div>
                <div class="stat-sub">${intensitySub}</div>
            </div>

            <div class="stat-box accent-coral" onclick="Tab1.openKpiModal('unempTrend')" title="Klicka för trend över inskrivna arbetslösa">
                <div class="stat-top-row">
                    <span class="stat-label">Inskrivna arbetslösa</span>
                    <span class="stat-hint">${latestArb ? latestArb.manad : "AF"}</span>
                </div>
                <div class="stat-value">${latestArb ? this.fmtInt(latestArb._arb) : "–"}</div>
                <div class="stat-sub">${this.fmtPctBadge(arbYoY, true)} jmf 12 mån sedan</div>
            </div>
        `;
    },

    setModalDenom(mode) {
        this.modalDenomOverride = mode;
        document.getElementById("btnDenomDag")?.classList.toggle("active", mode === "PER1000_DAG");
        document.getElementById("btnDenomInv")?.classList.toggle("active", mode === "PER1000_INV");
        if (this.activeModalType === "rankIntensity") {
            this.openKpiModal("rankIntensity", true);
        }
    },

    openKpiModal(type, keepDenomSwitch = false) {
        const modalEl = document.getElementById("kpiModal");
        if (!keepDenomSwitch && this.activeModalType === type && modalEl && !modalEl.classList.contains("hidden")) {
            this.closeKpiModal();
            return;
        }
        this.activeModalType = type;
        const switchEl = document.getElementById("kpiModalDenomSwitch");
        if (type === "rankIntensity") {
            switchEl?.classList.remove("hidden");
            if (!keepDenomSwitch) {
                const initMode = this.getIntensityMode();
                this.modalDenomOverride = initMode;
                document.getElementById("btnDenomDag")?.classList.toggle("active", initMode === "PER1000_DAG");
                document.getElementById("btnDenomInv")?.classList.toggle("active", initMode === "PER1000_INV");
            }
        } else {
            switchEl?.classList.add("hidden");
            this.modalDenomOverride = null;
        }
        const st = App.state;
        const regName = App.getRegionName(st.kommun);
        const scopeLabel = st.yrkesomrade === "Totalt" ? "Alla yrkesområden" : st.yrkesomrade;
        const modal = document.getElementById("kpiModal");
        const titleEl = document.getElementById("kpiModalTitle");
        const descEl = document.getElementById("kpiModalDesc");
        const kickerEl = document.getElementById("kpiModalKicker");
        const noteEl = document.getElementById("kpiModalNote");

        modal.classList.remove("hidden");
        if (this.kpiModalChart) this.kpiModalChart.destroy();

        let cfg = null;

        if (type === "jobs5y" || type === "ads5y") {
            const isJobs = type === "jobs5y";
            const s = this.lastPrimarySeries;
            const yrMap = new Map();
            s.allMonths.forEach((m, idx) => {
                const y = m.slice(0, 4);
                if (!yrMap.has(y)) yrMap.set(y, { sum: 0, months: 0 });
                yrMap.get(y).sum += isJobs ? s.rawJobsFull[idx] : s.rawAdsFull[idx];
                yrMap.get(y).months += 1;
            });
            const years = Array.from(yrMap.keys());
            const vals = years.map(y => yrMap.get(y).sum);
            const labels = years.map(y => yrMap.get(y).months < 12 ? `${y} (${yrMap.get(y).months} mån)` : y);

            kickerEl.textContent = `Årssummering • ${regName}`;
            titleEl.textContent = `${isJobs ? "Lediga jobb" : "Publicerade annonser"} per år (${scopeLabel})`;
            descEl.textContent = "Totalvolym per kalenderår. Sista året avser hittills publicerade månader.";
            noteEl.textContent = "Källa: Arbetsförmedlingen, Historiska platsannonser. Sista stapeln är markerad i gult eftersom året ännu inte är fullständigt.";

            cfg = {
                type: "bar",
                data: {
                    labels,
                    datasets: [{
                        label: isJobs ? "Lediga jobb" : "Annonser",
                        data: vals,
                        backgroundColor: labels.map(l => l.includes("(") ? THEME.yellow500 : THEME.teal700),
                        borderColor: labels.map(l => l.includes("(") ? THEME.teal900 : "transparent"),
                        borderWidth: labels.map(l => l.includes("(") ? 1.5 : 0),
                        borderRadius: 4
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { display: false } },
                    scales: { y: { beginAtZero: true } }
                }
            };
        } else if (type === "sectorMix") {
            const sPriv = App.buildSeriesFor(st.kommun, st.yrkesomrade, "Privat", "2020", "ABS");
            const sOff  = App.buildSeriesFor(st.kommun, st.yrkesomrade, "Offentlig", "2020", "ABS");

            kickerEl.textContent = `Sektorfördelning R12 • ${regName}`;
            titleEl.textContent = `Privat vs. Offentlig sektor – rullande 12-månaderstakt (${scopeLabel})`;
            descEl.textContent = "Jämför antalet lediga jobb per månad (R12) i privat och offentlig sektor sedan 2020.";
            noteEl.textContent = "Källa: Arbetsförmedlingen, Historiska platsannonser. R12 visar genomsnittlig månadstakt senaste 12 månaderna.";

            cfg = {
                type: "line",
                data: {
                    labels: sPriv.months,
                    datasets: [
                        {
                            label: "Privat sektor (R12)",
                            data: sPriv.r12Jobs,
                            borderColor: THEME.teal700,
                            backgroundColor: THEME.teal700,
                            borderWidth: 2.5,
                            pointRadius: 0,
                            tension: 0.25
                        },
                        {
                            label: "Offentlig sektor (R12)",
                            data: sOff.r12Jobs,
                            borderColor: THEME.coral,
                            backgroundColor: THEME.coral,
                            borderWidth: 2.5,
                            pointRadius: 0,
                            tension: 0.25
                        }
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: "index", intersect: false },
                    scales: { y: { beginAtZero: true } }
                }
            };
        } else if (type === "rankIntensity") {
            const intMode = this.modalDenomOverride || this.getIntensityMode();
            const useInv = intMode === "PER1000_INV";
            const codes = ["0180", "1480", "1280", "0380", "0580", "1880", "1980", "1283", "0581", "0680", "2480", "1281", "0000"];
            const items = [];
            for (const c of codes) {
                if (!AppData.regions.has(c)) continue;
                const ser = App.buildSeriesFor(c, st.yrkesomrade, "Totalt", "24M", "ABS");
                const n = ser.rawJobsFull.length;
                const j12 = ser.rawJobsFull.slice(Math.max(0, n - 12)).reduce((a, b) => a + b, 0);
                const den = App.getDenominator(c, AppData.latestPlatsbankenMonth);
                const dVal = den ? (useInv ? den._bef1666 : den._dagbef) : 0;
                if (dVal > 0) {
                    items.push({
                        kod: c,
                        namn: App.getRegionName(c),
                        val: +(j12 / (dVal / 1000)).toFixed(1)
                    });
                }
            }
            items.sort((a, b) => b.val - a.val);

            const metricTitle = useInv
                ? "Lediga jobb per 1 000 bosatta invånare (16–66 år)"
                : "Lediga jobb per 1 000 sysselsatta i dagbefolkningen";

            kickerEl.textContent = "Kommunjämförelse • Topp 12 kommuner & Riket";
            titleEl.textContent = `${metricTitle} (${scopeLabel})`;
            descEl.textContent = `Täljare: utannonserade jobb på arbetsställen i kommunen senaste 12 mån. Nämnare: ${useInv ? "bosatt befolkning 16–66 år" : "sysselsatta med arbetsplats i kommunen (dagbefolkning)"}.`;
            noteEl.innerHTML = `<strong>Metodnotis om pendling:</strong> Kommuner skiljer sig stort åt i pendlingsnetto. Vid nämnaren <em>dagbefolkning</em> mäts rekryteringstrycket mot arbetsplatsbasen på plats; vid <em>bosatt befolkning (16–66 år)</em> påverkas kvoten av nettoin- och utpendling samt studentandel. Ändra nämnare i toppfiltret <em>Skalning / Nämnare</em> för att växla direkt.`;

            cfg = {
                type: "bar",
                data: {
                    labels: items.map(x => x.namn),
                    datasets: [{
                        label: metricTitle,
                        data: items.map(x => x.val),
                        backgroundColor: items.map(x =>
                            x.kod === st.kommun ? THEME.yellow500 : (x.kod === "0000" ? THEME.compareGray : THEME.teal700)
                        ),
                        borderColor: items.map(x => x.kod === st.kommun ? THEME.teal900 : "transparent"),
                        borderWidth: items.map(x => x.kod === st.kommun ? 2 : 0),
                        borderRadius: 4
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { display: false } },
                    scales: { y: { beginAtZero: true } }
                }
            };
        } else if (type === "unempTrend") {
            const arbRows = AppData.arbByRegOmr.get(`${st.kommun}|${st.yrkesomrade}`) || [];
            kickerEl.textContent = `Arbetsförmedlingen • Månadsdata t.o.m. ${AppData.latestAfMonth}`;
            titleEl.textContent = `Inskrivna arbetslösa i ${regName} (${scopeLabel})`;
            descEl.textContent = "Månadsantal (staplar) och 12 månaders rullande medelvärde (linje).";
            noteEl.textContent = "Källa: Arbetsförmedlingen (inskrivna arbetslösa per yrkesområde och kommun).";

            cfg = {
                type: "bar",
                data: {
                    labels: arbRows.map(r => r.manad),
                    datasets: [
                        {
                            type: "line",
                            label: "R12 snitt inskrivna arbetslösa",
                            data: arbRows.map(r => r._r12Arb),
                            borderColor: THEME.coral,
                            backgroundColor: THEME.coral,
                            borderWidth: 2.5,
                            pointRadius: 0,
                            tension: 0.25,
                            order: 1
                        },
                        {
                            type: "bar",
                            label: "Inskrivna arbetslösa / månad",
                            data: arbRows.map(r => r._arb),
                            backgroundColor: THEME.coralLight,
                            borderRadius: 2,
                            order: 2
                        }
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: "index", intersect: false },
                    scales: { y: { beginAtZero: false } }
                }
            };
        }

        if (cfg) {
            this.kpiModalChart = new Chart(document.getElementById("kpiModalCanvas"), cfg);
        }
    },

    closeKpiModal() {
        this.activeModalType = null;
        document.getElementById("kpiModal").classList.add("hidden");
        if (this.kpiModalChart) {
            this.kpiModalChart.destroy();
            this.kpiModalChart = null;
        }
    },

    buildChartConfig(kind, sPrimary, sCompare) {
        const st = App.state;
        const isJobs = kind === "jobs";
        const unitLbl = App.getScaleUnitLabel(st.scale);

        if (st.sektor === "SPLIT") {
            const sPriv = App.buildSeriesFor(st.kommun, st.yrkesomrade, "Privat", st.period === "ALL" ? "2020" : st.period, st.scale);
            const sOff  = App.buildSeriesFor(st.kommun, st.yrkesomrade, "Offentlig", st.period === "ALL" ? "2020" : st.period, st.scale);
            return {
                type: "line",
                data: {
                    labels: sPriv.months,
                    datasets: [
                        {
                            label: `Privat sektor – R12 (${unitLbl})`,
                            data: isJobs ? sPriv.r12Jobs : sPriv.r12Ads,
                            borderColor: THEME.teal700,
                            backgroundColor: THEME.teal700,
                            borderWidth: 3,
                            pointRadius: 0,
                            pointHoverRadius: 4,
                            tension: 0.25
                        },
                        {
                            label: `Offentlig sektor – R12 (${unitLbl})`,
                            data: isJobs ? sOff.r12Jobs : sOff.r12Ads,
                            borderColor: THEME.coral,
                            backgroundColor: THEME.coral,
                            borderWidth: 3,
                            pointRadius: 0,
                            pointHoverRadius: 4,
                            tension: 0.25
                        }
                    ]
                },
                options: this.commonTimeOptions(st.scale)
            };
        }

        const datasets = [
            {
                type: "line",
                label: `${sPrimary.namn} – R12 snitt`,
                data: isJobs ? sPrimary.r12Jobs : sPrimary.r12Ads,
                borderColor: THEME.teal800,
                backgroundColor: THEME.teal800,
                borderWidth: 3,
                pointRadius: 0,
                pointHoverRadius: 4,
                tension: 0.25,
                order: 1
            }
        ];

        if (sCompare) {
            const cmpMap = new Map();
            sCompare.months.forEach((m, idx) => {
                cmpMap.set(m, isJobs ? sCompare.r12Jobs[idx] : sCompare.r12Ads[idx]);
            });
            datasets.push({
                type: "line",
                label: `${sCompare.namn} – R12 snitt`,
                data: sPrimary.months.map(m => cmpMap.has(m) ? cmpMap.get(m) : null),
                borderColor: THEME.coral,
                backgroundColor: THEME.coral,
                borderDash: [6, 4],
                borderWidth: 2.6,
                pointRadius: 0,
                pointHoverRadius: 4,
                tension: 0.25,
                order: 2
            });
        }

        datasets.push({
            type: "bar",
            label: `${sPrimary.namn} – månadsvärde`,
            data: isJobs ? sPrimary.jobs : sPrimary.ads,
            backgroundColor: THEME.teal300,
            borderColor: THEME.tealBorder,
            borderWidth: 1,
            borderRadius: 2,
            order: 3
        });

        return {
            type: "bar",
            data: { labels: sPrimary.months, datasets },
            options: this.commonTimeOptions(st.scale)
        };
    },

    commonTimeOptions(scaleMode) {
        const decimals = scaleMode === "ABS" ? 0 : 1;
        return {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: "index", intersect: false },
            plugins: {
                legend: {
                    position: "top",
                    labels: { usePointStyle: true, boxWidth: 10, font: { size: 12, weight: "600" } }
                },
                tooltip: {
                    callbacks: {
                        label: ctx => {
                            const v = ctx.parsed.y;
                            if (v === null || v === undefined) return `${ctx.dataset.label}: –`;
                            const formatted = v.toLocaleString("sv-SE", {
                                minimumFractionDigits: ctx.dataset.type === "line" ? 1 : decimals,
                                maximumFractionDigits: ctx.dataset.type === "line" ? 2 : decimals
                            });
                            return `${ctx.dataset.label}: ${formatted}`;
                        }
                    }
                }
            },
            scales: {
                x: {
                    grid: { display: false },
                    ticks: { autoSkip: true, maxTicksLimit: 16, maxRotation: 40, font: { size: 11 } }
                },
                y: {
                    beginAtZero: true,
                    grid: { color: "#ebf1f2" },
                    ticks: {
                        font: { size: 11 },
                        callback: val => Number(val).toLocaleString("sv-SE")
                    }
                }
            }
        };
    },

    renderMainCharts(sPrimary, sCompare) {
        const st = App.state;
        const scope = st.yrkesomrade === "Totalt" ? "Alla yrkesområden" : st.yrkesomrade;
        const sekText = st.sektor === "Totalt" ? "" : (st.sektor === "SPLIT" ? " • Privat vs. Offentlig" : ` • ${st.sektor} sektor`);
        const unitText = st.scale === "ABS" ? "" : ` (${App.getScaleUnitLabel(st.scale)})`;
        const cmpText = sCompare ? ` jmf med ${sCompare.namn}` : "";

        document.getElementById("titleJobsChart").textContent = `Lediga jobb${unitText} — ${sPrimary.namn}${cmpText}`;
        document.getElementById("subJobsChart").textContent = `${scope}${sekText} • Månadsvärden & rullande 12-månaderssnitt (R12)`;

        document.getElementById("titleAdsChart").textContent = `Publicerade annonser${unitText} — ${sPrimary.namn}${cmpText}`;
        document.getElementById("subAdsChart").textContent = `${scope}${sekText} • Månadsvärden & rullande 12-månaderssnitt (R12)`;

        if (this.jobsChart) this.jobsChart.destroy();
        this.jobsChart = new Chart(
            document.getElementById("jobsChartCanvas"),
            this.buildChartConfig("jobs", sPrimary, sCompare)
        );

        if (this.adsChart) this.adsChart.destroy();
        this.adsChart = new Chart(
            document.getElementById("adsChartCanvas"),
            this.buildChartConfig("ads", sPrimary, sCompare)
        );
    },

    renderGuideAndFootnotes(sPrimary, sCompare) {
        const st = App.state;
        const firstM = sPrimary.months[0] || "–";
        const lastM = sPrimary.months[sPrimary.months.length - 1] || "–";
        const scope = st.yrkesomrade === "Totalt" ? "samtliga yrkesområden" : `<strong>${st.yrkesomrade}</strong>`;

        let noteHtml = `Visar <strong>${sPrimary.namn}</strong>${sCompare ? " jämfört med <strong>" + sCompare.namn + "</strong>" : ""} för ${scope} under perioden <strong>${firstM}–${lastM}</strong> (${sPrimary.months.length} månader).`;
        if ((st.yrkesomrade !== "Totalt" || st.sektor !== "Totalt") && st.period === "ALL") {
            noteHtml += `<br><span style="color:#006672; font-weight:600;">Obs: Uppdelning på yrkesområde och sektor startar 2020-01.</span>`;
        }
        document.getElementById("activeSelectionSummary").innerHTML = noteHtml;

        const den = App.getDenominator(st.kommun, lastM);
        if (den) {
            const sign = den._pendling >= 0 ? "+" : "";
            document.getElementById("denomFootnote").innerHTML =
                `<strong>SCB-bas för ${sPrimary.namn} (${den.ar}):</strong> Befolkning 16–66 år: <strong>${this.fmtInt(den._bef1666)}</strong> • ` +
                `Dagbefolkning: <strong>${this.fmtInt(den._dagbef)}</strong> • ` +
                `Pendlingsnetto: <strong>${sign}${this.fmtInt(den._pendling)}</strong>.`;
        }
    },

    renderBottomTables() {
        const st = App.state;
        const regName = App.getRegionName(st.kommun);
        const sekFilter = (st.sektor === "Privat" || st.sektor === "Offentlig") ? st.sektor : "Totalt";

        const totalMonths = (AppData.tsTotalIndex.get(st.kommun) || []).map(r => r.manad);
        const last12Set = new Set(totalMonths.slice(-12));
        const prev12Set = new Set(totalMonths.slice(-24, -12));

        const fieldAgg = new Map();
        for (const r of (AppData.tsDetailByReg.get(st.kommun) || [])) {
            if (sekFilter !== "Totalt" && r.sektor !== sekFilter) continue;
            if (!fieldAgg.has(r.yrkesomrade)) {
                fieldAgg.set(r.yrkesomrade, { omr: r.yrkesomrade, jobs12: 0, ads12: 0, jobsPrev12: 0 });
            }
            const item = fieldAgg.get(r.yrkesomrade);
            if (last12Set.has(r.manad)) {
                item.jobs12 += r._jobs;
                item.ads12 += r._ads;
            } else if (prev12Set.has(r.manad)) {
                item.jobsPrev12 += r._jobs;
            }
        }

        const allFields = Array.from(fieldAgg.values()).sort((a, b) => b.jobs12 - a.jobs12);
        const totJobsAllFields = allFields.reduce((s, x) => s + x.jobs12, 0);
        this.lastTopFields = allFields;

        document.getElementById("titleTopFields").textContent = `Topp 6 yrkesområden i ${regName} (senaste 12 mån)`;
        document.getElementById("topFieldsBody").innerHTML = allFields.slice(0, 6).map(f => {
            const share = totJobsAllFields > 0 ? (f.jobs12 / totJobsAllFields) * 100 : 0;
            const yoy = f.jobsPrev12 > 0 ? ((f.jobs12 - f.jobsPrev12) / f.jobsPrev12) * 100 : null;
            const isSel = st.yrkesomrade === f.omr;
            const safeOmr = f.omr.replace(/'/g, "\\'");
            return `
                <tr class="clickable-row ${isSel ? "selected-row" : ""}" onclick="Tab1.toggleFieldFilter('${safeOmr}')" title="Klicka för att filtrera på ${f.omr}">
                    <td><strong>${f.omr}</strong></td>
                    <td class="num">${this.fmtInt(f.jobs12)}</td>
                    <td class="num">${this.fmtInt(f.ads12)}</td>
                    <td class="num">${this.fmtDec(share, 1)} %</td>
                    <td class="num">${this.fmtPctBadge(yoy)}</td>
                </tr>
            `;
        }).join("");

        const occAgg = new Map();
        for (const r of AppData.yrken12m) {
            if (r.kommun_kod !== st.kommun) continue;
            if (st.yrkesomrade !== "Totalt" && r.yrkesomrade !== st.yrkesomrade) continue;
            if (sekFilter !== "Totalt" && r.sektor !== sekFilter) continue;

            const ssyk = String(r.ssyk_kod || "").trim().padStart(4, "0");
            const namn = String(r.yrke_namn || "Okänt yrke").trim();
            if (!ssyk || ssyk === "0000" || namn.toLowerCase().includes("okänt")) continue;

            const key = `${ssyk}|${namn}`;
            if (!occAgg.has(key)) {
                occAgg.set(key, { ssyk, namn, omr: r.yrkesomrade, jobs: 0, ads: 0 });
            }
            const o = occAgg.get(key);
            o.jobs += r._jobs;
            o.ads += r._ads;
        }

        const topOcc = Array.from(occAgg.values()).sort((a, b) => b.jobs - a.jobs);
        this.lastTopOccupations = topOcc;

        const occScope = st.yrkesomrade === "Totalt" ? "alla områden" : st.yrkesomrade;
        document.getElementById("titleTopOccupations").textContent = `Topp 6 SSYK-yrken i ${regName} (${occScope})`;
        document.getElementById("topOccupationsBody").innerHTML = topOcc.slice(0, 6).map(o => {
            const q = App.ssykToQualification(o.ssyk);
            return `
                <tr>
                    <td><strong>${o.namn}</strong> <span style="color:#52676c; font-size:11.5px;">(${o.ssyk})</span></td>
                    <td><span class="qual-badge ${q.badgeClass}">${q.short}</span></td>
                    <td class="num">${this.fmtInt(o.jobs)}</td>
                    <td class="num">${this.fmtInt(o.ads)}</td>
                </tr>
            `;
        }).join("") || `<tr><td colspan="4">Inga yrkesrader för valt filter.</td></tr>`;
    },

    toggleFieldFilter(omr) {
        const nextVal = (App.state.yrkesomrade === omr) ? "Totalt" : omr;
        App.selectField(nextVal);
    },

    exportChartPNG(kind) {
        const sP = this.lastPrimarySeries;
        const sC = this.lastCompareSeries;
        if (!sP) return;
        const isJobs = kind === "jobs";
        const title = document.getElementById(isJobs ? "titleJobsChart" : "titleAdsChart").textContent;
        const subtitle = document.getElementById(isJobs ? "subJobsChart" : "subAdsChart").textContent +
            ` (${sP.months[0]}–${sP.months[sP.months.length - 1]})`;

        ExportUtils.exportChartJSPNG({
            chartConfigBuilder: () => this.buildChartConfig(kind, sP, sC),
            title,
            subtitle,
            filename: `${sP.namn}_${isJobs ? "lediga_jobb" : "annonser"}_${App.state.yrkesomrade}`
        });
    },

    exportChartCSV(kind) {
        const sP = this.lastPrimarySeries;
        const sC = this.lastCompareSeries;
        if (!sP) return;

        const headers = ["Manad", "Kommun", "Yrkesomrade", "Sektor", "Skalning"];
        if (kind === "jobs" || kind === "both") headers.push("Lediga_jobb", "Lediga_jobb_R12");
        if (kind === "ads" || kind === "both") headers.push("Antal_annonser", "Antal_annonser_R12");
        if (sC) headers.push(`Jamforelse_${sC.namn}_R12`);

        const cmpMap = new Map();
        if (sC) {
            sC.months.forEach((m, i) => cmpMap.set(m, kind === "ads" ? sC.r12Ads[i] : sC.r12Jobs[i]));
        }

        const rows = sP.months.map((m, i) => {
            const row = [m, sP.namn, App.state.yrkesomrade, App.state.sektor, App.getScaleUnitLabel(App.state.scale)];
            if (kind === "jobs" || kind === "both") row.push(sP.jobs[i], sP.r12Jobs[i]);
            if (kind === "ads" || kind === "both") row.push(sP.ads[i], sP.r12Ads[i]);
            if (sC) row.push(cmpMap.get(m) ?? "");
            return row;
        });

        ExportUtils.downloadCSV(headers, rows, `linkoping_oversikt_${sP.namn}_${kind}.csv`);
    },

    exportTopFieldsCSV() {
        const regName = App.getRegionName(App.state.kommun);
        const tot = this.lastTopFields.reduce((s, x) => s + x.jobs12, 0);
        const headers = ["Yrkesomrade", "Kommun", "Lediga_jobb_12m", "Annonser_12m", "Andel_jobb_pct", "Utveckling_1ar_pct"];
        const rows = this.lastTopFields.map(f => [
            f.omr, regName, f.jobs12, f.ads12,
            tot > 0 ? ((f.jobs12 / tot) * 100).toFixed(2) : "",
            f.jobsPrev12 > 0 ? (((f.jobs12 - f.jobsPrev12) / f.jobsPrev12) * 100).toFixed(1) : ""
        ]);
        ExportUtils.downloadCSV(headers, rows, `yrkesomraden_12m_${regName}.csv`);
    },

    exportTopOccupationsCSV() {
        const regName = App.getRegionName(App.state.kommun);
        const headers = ["SSYK_kod", "Yrke", "Yrkesomrade", "Kvalifikationsniva_SSYK", "Lediga_jobb_12m", "Annonser_12m"];
        const rows = this.lastTopOccupations.map(o => [
            o.ssyk, o.namn, o.omr, App.ssykToQualification(o.ssyk).short, o.jobs, o.ads
        ]);
        ExportUtils.downloadCSV(headers, rows, `topp_yrken_12m_${regName}.csv`);
    }
};

window.Tab1 = Tab1;
