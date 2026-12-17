/* ==========================================================================
   FLIK 6: FRAMTIDSUTSIKTER (5 ÅR & 2040) – UPPDATERAD VERSION
   - Dialogkort i 4 tidshorisonter (mörk header som i första prototypen)
   - Smart matchning för t.ex. Data/IT (primärt, sekundärt & namnnyckelord)
   - Filter i balanstal-diagrammet: Alla, Endast brist, Balans, Endast överskott
   - Komponentdiagram: växla mellan Tillgångs- & Efterfrågekomponenter (2023–2040)
   - Skattad kommunal effekt (antal personer) utifrån kommunens andel av länets sysselsatta
   ========================================================================== */

const Tab6 = {
    progChart: null,
    compChart: null,
    lastYbRows: [],
    lastProgRows: [],
    compMode: "BOTH",

    fmtInt(v) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return Math.round(v).toLocaleString("sv-SE");
    },

    fmtDec(v, d = 1) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return Number(v).toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d });
    },

    getRegionForForecast(kod, dataset) {
        if (dataset.some(r => r.region_kod === kod)) return kod;
        if (kod.startsWith("05") && dataset.some(r => r.region_kod === "05")) return "05";
        return "0000";
    },

    rowMatchesOmr(r, omr) {
        if (omr === "Totalt") return true;
        if (r.primart_yrkesomrade === omr) return true;
        const sek = String(r.sekundara_yrkesomraden || "").toLowerCase();
        const omrLow = omr.toLowerCase();
        if (sek && sek.includes(omrLow)) return true;

        // Extra nyckelordsmatchning så bl.a. Data/IT fångas upp korrekt från SCB:s utbildningsgrupper
        const namnLow = String(r.utbildningsgrupp_namn || "").toLowerCase();
        if (omrLow.includes("data/it")) {
            return namnLow.includes("data") || namnLow.includes("it ") || namnLow.includes("it –") || namnLow.includes("systemvet") || namnLow.includes("datavet");
        }
        return false;
    },

    getMunShareOfCounty(kod, omr) {
        // Beräknar vald kommuns andel av Östergötlands läns sysselsatta i valt yrkesområde (SCB BAS)
        const yr = AppData.empYears[0] || "2024";
        if (kod === "05" || kod === "0000") return 1.0;

        if (omr !== "Totalt") {
            const munEmp = AppData.empByRegYearOmr.get(`${kod}|${yr}|${omr}`) || 0;
            const lanEmp = AppData.empByRegYearOmr.get(`05|${yr}|${omr}`) || 0;
            if (lanEmp > 0 && munEmp > 0) return munEmp / lanEmp;
        }
        // Fallback: total dagbefolkning från data_kommun_namnare.csv
        const mDen = App.getDenominator(kod, yr);
        const lDen = App.getDenominator("05", yr);
        if (mDen && lDen && lDen._dagbef > 0) {
            return mDen._dagbef / lDen._dagbef;
        }
        return 0.38; // Linköpings ungefärliga andel av Östergötland
    },

    setCompMode(mode) {
        this.compMode = mode;
        document.getElementById("btnCompBoth")?.classList.toggle("active", mode === "BOTH");
        document.getElementById("btnCompSupply")?.classList.toggle("active", mode === "SUPPLY");
        document.getElementById("btnCompDemand")?.classList.toggle("active", mode === "DEMAND");
        const compReg = this.getRegionForForecast(App.state.kommun, AppData.scbKomponenter2040);
        this.renderKomponenterChart(compReg, App.state.yrkesomrade);
    },

    populateControls() {
        const eduSel = document.getElementById("selScbEduGroup");
        if (!eduSel || !AppData.scbKomponenter2040.length) return;
        const kod = App.state.kommun;
        const reg = this.getRegionForForecast(kod, AppData.scbKomponenter2040);
        const omr = App.state.yrkesomrade;

        const rows = AppData.scbKomponenter2040.filter(r =>
            r.region_kod === reg && this.rowMatchesOmr(r, omr)
        );
        const prev = eduSel.value;
        eduSel.innerHTML = rows.map(r =>
            `<option value="${r.utbildningsgrupp_kod}">${r.utbildningsgrupp_kod} – ${r.utbildningsgrupp_namn}</option>`
        ).join("");
        if (prev && rows.some(r => r.utbildningsgrupp_kod === prev)) {
            eduSel.value = prev;
        }
    },

    render() {
        this.populateControls();
        const st = App.state;
        const kod = st.kommun;
        const omr = st.yrkesomrade;

        const ybReg = this.getRegionForForecast(kod, AppData.yrkesbarometer);
        const progReg = this.getRegionForForecast(kod, AppData.scbPrognoser2040);
        const compReg = this.getRegionForForecast(kod, AppData.scbKomponenter2040);

        const ybRows = AppData.yrkesbarometer.filter(r =>
            r.region_kod === ybReg && (omr === "Totalt" || r.yrkesomrade === omr)
        );
        const progRows = AppData.scbPrognoser2040.filter(r =>
            r.region_kod === progReg && this.rowMatchesOmr(r, omr)
        );

        this.lastYbRows = ybRows;
        this.lastProgRows = progRows;

        this.renderDialogCard(kod, omr, ybRows, progRows, App.getRegionName(progReg));
        this.renderPrognosChart(progRows, App.getRegionName(progReg), omr, kod);
        this.renderKomponenterChart(compReg, omr);
        this.renderYbTable(ybRows, App.getRegionName(ybReg));
    },

    renderDialogCard(kod, omr, ybRows, progRows, progRegName) {
        const regName = App.getRegionName(kod);
        const scopeTitle = omr === "Totalt" ? "Alla yrkesområden (Totalt)" : omr;

        // 1. Historik & nuläge (Platsbanken 12m) + utbildningsnivåer
        const ser = App.buildSeriesFor(kod, omr, "Totalt", "24M", "ABS");
        const n = ser.rawJobsFull.length;
        const j12 = ser.rawJobsFull.slice(Math.max(0, n - 12)).reduce((a, b) => a + b, 0);
        const a12 = ser.rawAdsFull.slice(Math.max(0, n - 12)).reduce((a, b) => a + b, 0);
        const jPrev12 = n >= 24 ? ser.rawJobsFull.slice(n - 24, n - 12).reduce((a, b) => a + b, 0) : null;
        const diff12 = jPrev12 !== null ? (j12 - jPrev12) : null;
        const yoy = jPrev12 > 0 ? ((j12 - jPrev12) / jPrev12) * 100 : null;

        const months = AppData.months || [];
        const r12End = months.length ? months[months.length - 1] : "senaste mån";
        const r12Start = months.length >= 12 ? months[months.length - 12] : "";
        const periodR12Str = r12Start ? `${r12Start}–${r12End}` : "senaste 12 mån";

        let trendSentence = `Faktisk efterfrågan på arbetsställen i ${regName}.`;
        if (diff12 !== null && yoy !== null) {
            const riktning = diff12 > 0 ? "ökat" : (diff12 < 0 ? "minskat" : "varit oförändrad");
            const subst = diff12 > 0 ? "en ökning" : (diff12 < 0 ? "en minskning" : "en förändring");
            trendSentence = `Efterfrågan i form av nya lediga jobb har <strong>${riktning} med ${this.fmtInt(Math.abs(diff12))}</strong> jämfört med föregående 12 månader (${this.fmtInt(jPrev12)}), vilket motsvarar ${subst} med <strong>${yoy > 0 ? "+" : ""}${this.fmtDec(yoy, 1)} %</strong>.`;
        }

        // Beräkna andel per SSYK-kvalifikationsnivå för valt urval (12m) — samma nyckling som Flik 4
        const qualFromRow = (r) => {
            const rawCode = String(r._ssyk || r.ssyk_4 || r.ssyk_kod || r.ssyk || "").trim();
            const first = rawCode.charAt(0);
            if (first === "1" || first === "2") return "Eftergymnasial ≥ 3 år";
            if (first === "3") return "Eftergymnasial < 3 år";
            if (["0", "4", "5", "6", "7", "8"].includes(first)) return "Gymnasial";
            if (first === "9") return "Förgymnasial / kort intro";

            const existing = String(r._kvalNiva || r.kvalifikationsniva || r.utbildningsniva || r._edu || "").trim();
            if (existing && !existing.toLowerCase().includes("ej angiven") && !existing.toLowerCase().includes("okänd")) {
                return existing;
            }
            return "Övrigt / okänd nivå";
        };

        const qualAgg = new Map();
        let qualTotal = 0;
        for (const r of AppData.yrken12m) {
            if (r.kommun_kod !== kod) continue;
            if (omr !== "Totalt" && r._omr !== omr) continue;
            const q = qualFromRow(r);
            const jb = r._jobs || 0;
            if (jb > 0) {
                qualAgg.set(q, (qualAgg.get(q) || 0) + jb);
                qualTotal += jb;
            }
        }
        let qualLine = "";
        if (qualTotal > 0) {
            const topQuals = Array.from(qualAgg.entries())
                .sort((a, b) => b[1] - a[1])
                .slice(0, 3)
                .map(([q, jb]) => `${q}: <strong>${this.fmtDec((jb / qualTotal) * 100, 0)} %</strong>`);
            qualLine = `<div class="dialog-box-desc" style="margin-top:6px;"><em>Andel per utbildningsnivå:</em> ${topQuals.join(" • ")}.</div>`;
        }

        // 2. Toppyrken (SSYK-4 12m)
        const occAgg = new Map();
        for (const r of AppData.yrken12m) {
            if (r.kommun_kod !== kod) continue;
            if (omr !== "Totalt" && r._omr !== omr) continue;
            if (!r._yrkeNamn) continue;
            occAgg.set(r._yrkeNamn, (occAgg.get(r._yrkeNamn) || 0) + r._jobs);
        }
        const topOccs = Array.from(occAgg.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6);
        const chipsHtml = topOccs.length
            ? topOccs.map(([nm, jb], i) => `<span class="dialog-chip ${i < 3 ? "highlight" : ""}">${nm} (${this.fmtInt(jb)})</span>`).join(" ")
            : `<span style="color:#52676c; font-size:12px;">Inga enskilda yrkesrader för urvalet.</span>`;

        // 3. Medellång sikt 1–5 år (AF Yrkesbarometer)
        const ybWithProg = ybRows.filter(r => r.prognos_5_ar);
        const okar = ybWithProg.filter(r => r.prognos_5_ar.toLowerCase().includes("öka")).length;
        const minskar = ybWithProg.filter(r => r.prognos_5_ar.toLowerCase().includes("minsk")).length;
        const storBrist = ybRows.filter(r => (r.jobbmojligheter_nulage || "").toLowerCase().includes("stora")).length;
        const ybOmgang = ybRows.find(r => r.barometer_omgang)?.barometer_omgang || "senaste omgången";

        // 4. Lång sikt 2040 (SCB + explicit förklaring av balanstal + skattad kommunal effekt)
        const share = this.getMunShareOfCounty(kod, omr);
        const bristRows = progRows.filter(r => r._balansPct !== null && r._balansPct < -2);
        const sumCountyGap = bristRows.reduce((s, r) => s + (r._tillg40 - r._efter40), 0);
        const estLocalGap = Math.round(sumCountyGap * share);
        const sharePctStr = this.fmtDec(share * 100, 1);

        document.getElementById("framtidDialogGrid").innerHTML = `
            <div class="dialog-card-wrap">
                <div class="dialog-card-header">
                    <span class="dialog-kicker">DIALOGKORT • NÄRINGSLIV &amp; UTBILDNING</span>
                    <div class="dialog-main-title">${regName} • ${scopeTitle}</div>
                </div>
                <div class="dialog-grid-4">
                    <div class="dialog-box b-teal">
                        <div class="dialog-box-kicker">1. HISTORIK &amp; NULÄGE (PLATSBANKEN • ${periodR12Str})</div>
                        <div class="dialog-box-val">${this.fmtInt(j12)} lediga jobb <span class="dialog-box-subval">(${this.fmtInt(a12)} ann.)</span></div>
                        <div class="dialog-box-desc">${trendSentence}</div>
                        ${qualLine}
                    </div>
                    <div class="dialog-box b-teal">
                        <div class="dialog-box-kicker">2. STÖRSTA EFTERFRÅGADE YRKEN (SSYK-4 • ${periodR12Str})</div>
                        <div class="dialog-chips-wrap">${chipsHtml}</div>
                    </div>
                    <div class="dialog-box b-teal">
                        <div class="dialog-box-kicker">3. MEDELLÅNG SIKT: 1–5 ÅR (AF YRKESBAROMETER • ${ybOmgang})</div>
                        <div class="dialog-box-val">${ybWithProg.length ? `${okar} ökar / ${minskar} minskar` : "–"}</div>
                        <div class="dialog-box-desc">Av ${ybWithProg.length} bedömda yrken i ${progRegName} förväntas <strong>${okar}</strong> få ökade och <strong>${minskar}</strong> minskade jobbmöjligheter på 5 års sikt. I nuläget har <strong>${storBrist}</strong> av ${ybRows.length} yrken stora möjligheter till jobb.</div>
                    </div>
                    <div class="dialog-box b-teal">
                        <div class="dialog-box-kicker">4. LÅNG SIKT: 2023–2040 (SCB ${progRegName.toUpperCase()})</div>
                        <div class="dialog-box-val">${bristRows.length} bristgrupper ${estLocalGap < 0 ? `<span class="dialog-box-subval">≈ ${this.fmtInt(estLocalGap)} pers (brist på arbetskraft 2040)</span>` : (estLocalGap > 0 ? `<span class="dialog-box-subval">≈ +${this.fmtInt(estLocalGap)} pers (överskott på arbetskraft 2040)</span>` : "")}</div>
                        <div class="dialog-box-desc"><strong>SCB:s balanstal</strong> visar skillnaden mellan beräknad tillgång och efterfrågan på arbetskraft år 2040 (<em>negativt = brist, positivt = överskott</em>). Den lokala effekten skattas utifrån ${regName}s andel (${sharePctStr} %) av länets sysselsatta i området. <em>Indikator – pendlingsberoende.</em></div>
                    </div>
                </div>
            </div>
        `;
    },

    renderPrognosChart(progRows, progRegName, omr, kod) {
        const mode = document.getElementById("selProgBalanceFilter")?.value || "ALL";
        const share = this.getMunShareOfCounty(kod, omr);

        let pool = [...progRows].filter(r => r._balansPct !== null);
        if (mode === "DEFICIT") pool = pool.filter(r => r._balansPct < -2);
        else if (mode === "BALANCE") pool = pool.filter(r => r._balansPct >= -2 && r._balansPct <= 2);
        else if (mode === "SURPLUS") pool = pool.filter(r => r._balansPct > 2);

        let sorted;
        if (mode === "ALL" && pool.length > 20) {
            const asc = [...pool].sort((a, b) => a._balansPct - b._balansPct);
            const topDef = asc.slice(0, 10);
            const topSur = asc.slice(-10).filter(x => !topDef.includes(x));
            sorted = [...topDef, ...topSur];
        } else {
            sorted = pool.sort((a, b) => a._balansPct - b._balansPct).slice(0, 22);
        }

        document.getElementById("titleProg2040").textContent =
            `SCB Prognos 2040: Balanstal (%) per utbildningsgrupp — ${progRegName}`;
        document.getElementById("subProg2040").textContent =
            `${omr === "Totalt" ? "Alla yrkesområden" : omr} • Negativt värde = brist • Hovra för skattad effekt i antal personer i ${App.getRegionName(kod)}`;

        if (this.progChart) this.progChart.destroy();
        this.progChart = new Chart(document.getElementById("prog2040Canvas"), {
            type: "bar",
            data: {
                labels: sorted.map(r => r.utbildningsgrupp_namn.length > 42 ? r.utbildningsgrupp_namn.slice(0, 41) + "…" : r.utbildningsgrupp_namn),
                datasets: [{
                    label: "Balanstal 2040 (%)",
                    data: sorted.map(r => r._balansPct),
                    backgroundColor: sorted.map(r => r._balansPct < -2 ? THEME.coral : (r._balansPct > 2 ? THEME.teal700 : THEME.yellow500)),
                    borderRadius: 3
                }]
            },
            options: {
                indexAxis: "y",
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: ctx => {
                                const row = sorted[ctx.dataIndex];
                                const countyGap = row._tillg40 - row._efter40;
                                const localGap = Math.round(countyGap * share);
                                return [
                                    `Balanstal (län): ${this.fmtDec(row._balansPct, 1)} %`,
                                    `Länets skillnad 2040: ${countyGap > 0 ? "+" : ""}${this.fmtInt(countyGap)} pers`,
                                    `Skattad effekt i ${App.getRegionName(kod)}: ≈ ${localGap > 0 ? "+" : ""}${this.fmtInt(localGap)} pers`
                                ];
                            }
                        }
                    }
                },
                scales: {
                    x: { grid: { color: "#ebf1f2" } },
                    y: { grid: { display: false }, ticks: { autoSkip: false, font: { size: 11 } } }
                }
            }
        });
    },

    renderKomponenterChart(compReg, omr) {
        const eduCode = document.getElementById("selScbEduGroup")?.value || "";
        const row = AppData.scbKomponenter2040.find(r =>
            r.region_kod === compReg &&
            this.rowMatchesOmr(r, omr) &&
            (!eduCode || r.utbildningsgrupp_kod === eduCode)
        );

        if (!row) {
            document.getElementById("titleComp2040").textContent = "Komponenter 2023–2040 (saknas för urvalet)";
            if (this.compChart) this.compChart.destroy();
            return;
        }

        const gap2040 = row._t40 - row._e40;
        const share = this.getMunShareOfCounty(App.state.kommun, omr);
        const estLocalGap = Math.round(gap2040 * share);

        document.getElementById("titleComp2040").textContent =
            `${this.compMode === "SUPPLY" ? "Tillgångskomponenter" : "Efterfrågekomponenter"} 2023–2040: ${row.utbildningsgrupp_namn}`;
        document.getElementById("subComp2040").textContent =
            `Län – Tillgång 2040: ${this.fmtInt(row._t40)} vs. Efterfrågan 2040: ${this.fmtInt(row._e40)} (gap: ${gap2040 > 0 ? "+" : ""}${this.fmtInt(gap2040)} pers, balanstal ${this.fmtDec(row._balansPct, 1)} %) • Skattad effekt ${App.getRegionName(App.state.kommun)}: ≈ ${estLocalGap > 0 ? "+" : ""}${this.fmtInt(estLocalGap)} pers`;

        if (this.compChart) this.compChart.destroy();

        if (this.compMode === "BOTH") {
            const gap2040Label = gap2040 < 0 ? "Brist 2040 (netto)" : (gap2040 > 0 ? "Överskott 2040 (netto)" : "Balans 2040 (netto)");
            const gapColor = gap2040 < 0 ? THEME.coral : (gap2040 > 0 ? THEME.green : THEME.yellow500);
            document.getElementById("titleComp2040").textContent =
                `Tillgång vs. Efterfrågan (2023 & 2040) samt nettobalans: ${row.utbildningsgrupp_namn}`;
            this.compChart = new Chart(document.getElementById("comp2040Canvas"), {
                type: "bar",
                data: {
                    labels: ["2023 (utgångsläge)", "2040 (prognos)", "Förändring 2023–2040", gap2040Label],
                    datasets: [
                        {
                            label: "Tillgång (personer)",
                            data: [row._t23, row._t40, row._t40 - row._t23, null],
                            backgroundColor: THEME.teal700,
                            borderRadius: 4
                        },
                        {
                            label: "Efterfrågan (personer)",
                            data: [row._e23, row._e40, row._e40 - row._e23, null],
                            backgroundColor: THEME.coral,
                            borderRadius: 4
                        },
                        {
                            label: "Balans 2040 (Tillgång − Efterfrågan)",
                            data: [null, null, null, gap2040],
                            backgroundColor: gapColor,
                            borderColor: THEME.teal900,
                            borderWidth: 1.5,
                            borderRadius: 4
                        }
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: {
                        legend: { position: "top", labels: { boxWidth: 12 } },
                        tooltip: {
                            callbacks: {
                                label: ctx => {
                                    const v = ctx.parsed.y;
                                    if (v === null || v === undefined) return null;
                                    const sign = v > 0 && ctx.datasetIndex === 2 ? "+" : "";
                                    return `${ctx.dataset.label}: ${sign}${this.fmtInt(v)} pers`;
                                }
                            }
                        }
                    },
                    scales: {
                        x: { grid: { display: false } },
                        y: { grid: { color: "#ebf1f2" } }
                    }
                }
            });
            return;
        }

        let labels, vals;
        if (this.compMode === "SUPPLY") {
            labels = ["Examination", "Inrikes flyttnetto", "Migrationsnetto", "Vidareutbildning", "Lämnar arb.kraften", "Netto tillgång"];
            vals = [row._exam, row._flytt, row._migr, row._vidare, row._lamnar, row._t40 - row._t23];
        } else {
            labels = ["Näringsgren", "Yrkesstruktur", "Utbildningsväxling", "Samspelseffekt", "Netto efterfrågan"];
            vals = [row._eNar, row._eYrke, row._eUtb, row._eSams, row._e40 - row._e23];
        }

        this.compChart = new Chart(document.getElementById("comp2040Canvas"), {
            type: "bar",
            data: {
                labels,
                datasets: [{
                    label: "Antal personer (län)",
                    data: vals,
                    backgroundColor: vals.map((v, i) => i === vals.length - 1 ? THEME.yellow500 : (v >= 0 ? THEME.teal700 : THEME.coral)),
                    borderColor: vals.map((_, i) => i === vals.length - 1 ? THEME.teal900 : "transparent"),
                    borderWidth: vals.map((_, i) => i === vals.length - 1 ? 1.5 : 0),
                    borderRadius: 4
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    x: { grid: { display: false } },
                    y: { grid: { color: "#ebf1f2" } }
                }
            }
        });
    },

    renderYbTable(ybRows, regName) {
        document.getElementById("titleYbTable").textContent =
            `Arbetsförmedlingens Yrkesbarometer (5 år) — ${regName}`;
        document.getElementById("ybTableBody").innerHTML = ybRows.slice(0, 60).map(r => `
            <tr>
                <td><strong>${r.ssyk_kod}</strong></td>
                <td><strong>${r.yrke_namn}</strong></td>
                <td>${r.yrkesomrade}</td>
                <td>${r.jobbmojligheter_nulage || "–"}</td>
                <td>${r.rekryteringslage || "–"}</td>
                <td>${r.prognos_5_ar || "–"}</td>
                <td>${r.barometer_omgang || "–"}</td>
            </tr>
        `).join("") || `<tr><td colspan="7">Inga rader i Yrkesbarometern för valt urval.</td></tr>`;
    },

    exportCSV() {
        const regName = App.getRegionName(App.state.kommun);
        const share = this.getMunShareOfCounty(App.state.kommun, App.state.yrkesomrade);
        const headers = ["Region", "Yrkesomrade", "Utbildningsgrupp_kod", "Utbildningsgrupp", "Tillgang_2040", "Efterfragan_2040", "Balanstal_2040_pct", "Skattad_kommunal_effekt_pers", "Bedomning_2040"];
        const rows = this.lastProgRows.map(r => {
            const gap = r._t40 - r._e40;
            return [
                r.region_namn, r.primart_yrkesomrade, r.utbildningsgrupp_kod, r.utbildningsgrupp_namn,
                r._t40, r._e40, r._balansPct ?? "", Math.round(gap * share), r.bedomning_2040
            ];
        });
        ExportUtils.downloadCSV(headers, rows, `framtidsutsikter_2040_${regName}.csv`);
    }
};

window.Tab6 = Tab6;
