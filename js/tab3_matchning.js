/* ==========================================================================
   FLIK 3: UTBUD & MATCHNING (Inskrivna arbetslösa vs. Efterfrågan)
   - Valbar referensmånad för barometer-/jämförelsebehov
   - Enhetlig månad mellan flaggkort och matchningstabell (inga motstridiga tal)
   - Alla kategorier (inkl. Kropps- och skönhetsvård & ej yrkesbestämt) i tabellen
   - Växlingsbar y-axel (kappad vs. från 0) på övre arbetslöshetsdiagrammet
   ========================================================================== */

const Tab3 = {
    unempChart: null,
    matchChart: null,
    lastUnempRows: [],
    lastCmpUnempRows: [],
    lastMatchRows: [],
    sortKey: "arbCur",
    sortDir: "desc",
    capUnempAxis: true,

    fmtInt(v) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return Math.round(v).toLocaleString("sv-SE");
    },

    fmtDec(v, d = 1) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return Number(v).toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d });
    },

    fmtScaleVal(v, scaleMode) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return scaleMode === "ABS" ? this.fmtInt(v) : this.fmtDec(v, 1);
    },

    populateMonthSelector(kod) {
        const sel = document.getElementById("selMatchMonth");
        if (!sel) return;
        const totRows = AppData.arbByRegOmr.get(`${kod}|Totalt`) || [];
        const months = totRows.map(r => r.manad).filter(Boolean).sort();
        if (!months.length) return;

        const prevSelected = sel.value;
        const revMonths = [...months].reverse();
        sel.innerHTML = revMonths.map((m, idx) =>
            `<option value="${m}">${m}${idx === 0 ? " (senaste AF)" : ""}</option>`
        ).join("");

        if (prevSelected && months.includes(prevSelected)) {
            sel.value = prevSelected;
        } else {
            sel.value = months[months.length - 1];
        }
        return sel.value;
    },

    getSelectedMonth(kod) {
        const refM = this.populateMonthSelector(kod);
        if (refM) return refM;
        const totRows = AppData.arbByRegOmr.get(`${kod}|Totalt`) || [];
        return totRows[totRows.length - 1]?.manad || AppData.latestAfMonth;
    },

    toggleAxisCap() {
        this.capUnempAxis = !this.capUnempAxis;
        const st = App.state;
        const cmpKod = st.compare && st.compare !== "NONE" ? st.compare : null;
        const refMonth = this.getSelectedMonth(st.kommun);
        this.renderUnempSeries(
            st.kommun,
            App.getRegionName(st.kommun),
            cmpKod,
            cmpKod ? App.getRegionName(cmpKod) : null,
            st.yrkesomrade,
            st.period,
            st.scale,
            refMonth
        );
    },

    getJobsByFieldForMonths(kod, monthSet) {
        const byMonthOmr = new Map();
        for (const r of (AppData.tsDetailByReg.get(kod) || [])) {
            if (!monthSet.has(r.manad)) continue;
            const key = `${r.manad}|${r.yrkesomrade}`;
            if (!byMonthOmr.has(key)) {
                byMonthOmr.set(key, { omr: r.yrkesomrade, hasTot: false, totJobs: 0, partsJobs: 0 });
            }
            const slot = byMonthOmr.get(key);
            const sek = String(r.sektor || "").trim().toLowerCase();
            if (sek === "totalt" || sek === "alla") {
                slot.hasTot = true;
                slot.totJobs += (r._jobs || 0);
            } else {
                slot.partsJobs += (r._jobs || 0);
            }
        }

        const jobsByOmr = new Map();
        for (const slot of byMonthOmr.values()) {
            const val = slot.hasTot ? slot.totJobs : slot.partsJobs;
            jobsByOmr.set(slot.omr, (jobsByOmr.get(slot.omr) || 0) + val);
        }
        return jobsByOmr;
    },

    getAllUnempCategories(kod) {
        const catSet = new Set(AppData.yrkesomraden);
        for (const key of AppData.arbByRegOmr.keys()) {
            const [rk, omrName] = key.split("|");
            if (rk === kod && omrName && omrName !== "Totalt") {
                catSet.add(omrName);
            }
        }
        return Array.from(catSet).sort((a, b) => {
            const aUnk = a.toLowerCase().includes("okänt") || a.toLowerCase().includes("ej yrkes");
            const bUnk = b.toLowerCase().includes("okänt") || b.toLowerCase().includes("ej yrkes");
            if (aUnk && !bUnk) return 1;
            if (!aUnk && bUnk) return -1;
            return a.localeCompare(b, "sv");
        });
    },

    render() {
        const st = App.state;
        const kod = st.kommun;
        const cmpKod = st.compare && st.compare !== "NONE" ? st.compare : null;
        const regName = App.getRegionName(kod);
        const cmpName = cmpKod ? App.getRegionName(cmpKod) : null;
        const omr = st.yrkesomrade;
        const refMonth = this.getSelectedMonth(kod);

        this.renderFlags(kod, refMonth, st.scale);
        this.renderUnempSeries(kod, regName, cmpKod, cmpName, omr, st.period, st.scale, refMonth);
        this.renderMatchingView(kod, regName, cmpKod, cmpName, omr, st.scale, refMonth);
    },

    renderFlags(kod, refMonth, scaleMode) {
        const cats = this.getAllUnempCategories(kod);
        const changes = [];

        for (const omr of cats) {
            const rows = AppData.arbByRegOmr.get(`${kod}|${omr}`) || [];
            if (!rows.length) continue;
            const idx = rows.findIndex(r => r.manad === refMonth);
            const cur = idx >= 0 ? rows[idx] : rows[rows.length - 1];
            const prevIdx = idx >= 0 ? idx - 12 : rows.findIndex(r => r.manad === cur.manad) - 12;
            const prev = prevIdx >= 0 ? rows[prevIdx] : null;
            if (!prev) continue;

            const diffRaw = cur._arb - prev._arb;
            const diffScaled = App.scaleValue(diffRaw, kod, cur.manad, scaleMode);
            const pct = prev._arb > 0 ? (diffRaw / prev._arb) * 100 : null;
            changes.push({ omr, curVal: cur._arb, prevVal: prev._arb, diffRaw, diffScaled, pct, manad: cur.manad });
        }

        const topInc = [...changes].filter(x => x.diffRaw > 0).sort((a, b) => b.diffRaw - a.diffRaw).slice(0, 3);
        const topDec = [...changes].filter(x => x.diffRaw < 0).sort((a, b) => a.diffRaw - b.diffRaw).slice(0, 3);
        const isAbs = scaleMode === "ABS";

        const renderList = (arr, isInc) => arr.length
            ? arr.map(x => {
                const safe = x.omr.replace(/'/g, "\\'");
                const sign = x.diffRaw > 0 ? "+" : "";
                const diffText = isAbs
                    ? `${sign}${this.fmtInt(x.diffRaw)}`
                    : `${sign}${this.fmtDec(x.diffScaled, 1)}`;
                return `
                    <div class="flag-item" onclick="App.selectField('${safe}')" title="Klicka för att filtrera på ${x.omr}">
                        <span>${x.omr}</span>
                        <span class="${isInc ? "trend-down" : "trend-up"}">${diffText} (${sign}${this.fmtDec(x.pct, 1)} %)</span>
                    </div>
                `;
            }).join("")
            : `<div style="font-size:12px; color:#52676c;">Inga tydliga förändringar registrerade för ${refMonth}.</div>`;

        document.getElementById("unempFlagGrid").innerHTML = `
            <div class="flag-card inc">
                <div class="flag-title">🔺 Störst ökning av inskrivna arbetslösa (12m • ${refMonth})</div>
                ${renderList(topInc, true)}
            </div>
            <div class="flag-card dec">
                <div class="flag-title">🔻 Störst minskning av inskrivna arbetslösa (12m • ${refMonth})</div>
                ${renderList(topDec, false)}
            </div>
        `;
    },

    renderUnempSeries(kod, regName, cmpKod, cmpName, omr, periodMode, scaleMode, refMonth) {
        const allRows = AppData.arbByRegOmr.get(`${kod}|${omr}`) || [];
        let endIdx = allRows.length;
        if (refMonth) {
            const foundIdx = allRows.findIndex(r => r.manad === refMonth);
            if (foundIdx >= 0) endIdx = foundIdx + 1;
        }
        const slicedByMonth = allRows.slice(0, endIdx);

        let startIdx = 0;
        if (periodMode === "36M") startIdx = Math.max(0, slicedByMonth.length - 36);
        else if (periodMode === "24M") startIdx = Math.max(0, slicedByMonth.length - 24);

        const rows = slicedByMonth.slice(startIdx);
        this.lastUnempRows = rows;

        const months = rows.map(r => r.manad);
        const vals = rows.map(r => App.scaleValue(r._arb, kod, r.manad, scaleMode));
        const r12Vals = rows.map(r => App.scaleValue(r._r12Arb, kod, r.manad, scaleMode));

        const scopeLbl = omr === "Totalt" ? "Alla yrkesområden (inkl. ej yrkesbestämt)" : omr;
        const unitLbl = scaleMode === "ABS" ? "" : ` (${App.getScaleUnitLabel(scaleMode)})`;
        const cmpTitlePart = cmpName ? ` vs. ${cmpName}` : "";

        document.getElementById("titleUnempSeries").textContent =
            `Inskrivna arbetslösa${unitLbl} — ${regName}${cmpTitlePart} (${scopeLbl})`;
        document.getElementById("badgeUnempMonth").textContent =
            `T.o.m. ${months[months.length - 1] || refMonth || AppData.latestAfMonth}`;

        const capBadge = document.getElementById("badgeUnempAxisCap");
        const capBtn = document.getElementById("btnToggleUnempCap");
        if (capBadge) {
            capBadge.textContent = this.capUnempAxis ? "Y-axel: Kappad (inzoomad)" : "Y-axel: Startar på 0";
            capBadge.style.background = this.capUnempAxis ? "#fef8db" : "#e3f2f4";
            capBadge.style.color = this.capUnempAxis ? "#7c5f00" : "#004f59";
        }
        if (capBtn) {
            capBtn.textContent = this.capUnempAxis ? "📏 Visa från 0" : "🔍 Kapa axel";
        }

        const datasets = [
            {
                type: "line",
                label: `${regName} – R12 snitt`,
                data: r12Vals,
                borderColor: THEME.coral,
                backgroundColor: THEME.coral,
                borderWidth: 3,
                pointRadius: 0,
                tension: 0.25,
                order: 1
            }
        ];

        let cmpR12Aligned = [];
        this.lastCmpUnempRows = [];
        if (cmpKod) {
            const cmpAll = AppData.arbByRegOmr.get(`${cmpKod}|${omr}`) || [];
            const cmpMap = new Map(cmpAll.map(r => [r.manad, r]));
            cmpR12Aligned = months.map(m => {
                const cr = cmpMap.get(m);
                return cr ? App.scaleValue(cr._r12Arb, cmpKod, m, scaleMode) : null;
            });
            this.lastCmpUnempRows = months.map(m => cmpMap.get(m) || null);
            datasets.push({
                type: "line",
                label: `${cmpName} – R12 snitt`,
                data: cmpR12Aligned,
                borderColor: THEME.teal800,
                backgroundColor: THEME.teal800,
                borderDash: [6, 4],
                borderWidth: 2.6,
                pointRadius: 0,
                tension: 0.25,
                order: 2
            });
        }

        const numericVals = [...vals, ...r12Vals, ...cmpR12Aligned].filter(v => typeof v === "number" && Number.isFinite(v));
        const minNum = numericVals.length ? Math.min(...numericVals) : 0;
        const yMin = this.capUnempAxis ? Math.max(0, +(minNum * 0.85).toFixed(2)) : 0;

        datasets.push({
            type: "bar",
            label: `${regName} – inskrivna / månad`,
            data: vals,
            backgroundColor: THEME.coralLight,
            borderColor: THEME.coral,
            borderWidth: 0.8,
            order: 3
        });

        if (this.unempChart) this.unempChart.destroy();
        this.unempChart = new Chart(document.getElementById("unempSeriesCanvas"), {
            type: "bar",
            data: { labels: months, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: "index", intersect: false },
                plugins: { legend: { position: "top", labels: { usePointStyle: true, boxWidth: 10 } } },
                scales: {
                    x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 16 } },
                    y: { min: yMin, beginAtZero: !this.capUnempAxis, grid: { color: "#ebf1f2" } }
                }
            }
        });
    },

    renderMatchingView(kod, regName, cmpKod, cmpName, selectedOmr, scaleMode, refMonth) {
        const allPbMonths = (AppData.tsTotalIndex.get(kod) || []).map(r => r.manad).filter(Boolean).sort();
        const eligiblePbMonths = refMonth ? allPbMonths.filter(m => m <= refMonth) : allPbMonths;
        const windowMonths = (eligiblePbMonths.length ? eligiblePbMonths : allPbMonths).slice(-12);
        const windowSet = new Set(windowMonths);
        const endWinM = windowMonths[windowMonths.length - 1] || refMonth || AppData.latestPlatsbankenMonth;
        const startWinM = windowMonths[0] || "";

        const jobsByOmr = this.getJobsByFieldForMonths(kod, windowSet);
        const cmpJobsByOmr = cmpKod ? this.getJobsByFieldForMonths(cmpKod, windowSet) : null;
        const cats = this.getAllUnempCategories(kod);

        const matchRows = [];
        for (const omr of cats) {
            const arbRows = AppData.arbByRegOmr.get(`${kod}|${omr}`) || [];
            const idx = arbRows.findIndex(r => r.manad === refMonth);
            const curRow = idx >= 0 ? arbRows[idx] : arbRows[arbRows.length - 1];
            const prevIdx = idx >= 0 ? idx - 12 : (curRow ? arbRows.findIndex(r => r.manad === curRow.manad) - 12 : -1);
            const prevRow = prevIdx >= 0 ? arbRows[prevIdx] : null;

            const arbCurRaw = curRow ? curRow._arb : 0;
            const diff12Raw = (curRow && prevRow) ? (curRow._arb - prevRow._arb) : null;
            const pct12 = (curRow && prevRow && prevRow._arb > 0) ? ((curRow._arb - prevRow._arb) / prevRow._arb) * 100 : null;
            const jobs12Raw = jobsByOmr.get(omr) || 0;
            const arbPer100Jobs = jobs12Raw > 0 ? (arbCurRaw / jobs12Raw) * 100 : null;

            const arbCurScaled = App.scaleValue(arbCurRaw, kod, refMonth, scaleMode);
            const diff12Scaled = diff12Raw !== null ? App.scaleValue(diff12Raw, kod, refMonth, scaleMode) : null;
            const jobs12Scaled = App.scaleValue(jobs12Raw, kod, endWinM, scaleMode);

            let cmpArbCurScaled = null;
            let cmpJobs12Scaled = null;
            if (cmpKod) {
                const cArbRows = AppData.arbByRegOmr.get(`${cmpKod}|${omr}`) || [];
                const cIdx = cArbRows.findIndex(r => r.manad === refMonth);
                const cCur = cIdx >= 0 ? cArbRows[cIdx] : cArbRows[cArbRows.length - 1];
                const cArbRaw = cCur ? cCur._arb : 0;
                const cJobsRaw = cmpJobsByOmr ? (cmpJobsByOmr.get(omr) || 0) : 0;
                cmpArbCurScaled = App.scaleValue(cArbRaw, cmpKod, refMonth, scaleMode);
                cmpJobs12Scaled = App.scaleValue(cJobsRaw, cmpKod, endWinM, scaleMode);
            }

            matchRows.push({
                omr,
                arbCur: arbCurScaled ?? 0,
                arbCurRaw,
                diff12: diff12Scaled,
                diff12Raw,
                pct12,
                jobs12: jobs12Scaled ?? 0,
                jobs12Raw,
                arbPer100Jobs,
                cmpArbCur: cmpArbCurScaled,
                cmpJobs12: cmpJobs12Scaled
            });
        }

        this.lastMatchRows = matchRows;

        const unitSuffix = scaleMode === "ABS" ? "" : ` (${App.getScaleUnitLabel(scaleMode)})`;
        document.getElementById("badgeMatchPeriod").textContent = `Jobb ${startWinM}–${endWinM} • Arb.löshet ${refMonth}`;
        document.getElementById("titleMatchingBar").textContent = cmpName
            ? `Inskrivna arbetslösa (${refMonth}) vs. Lediga jobb (12m)${unitSuffix} — ${regName} (jämför med ${cmpName})`
            : `Inskrivna arbetslösa (${refMonth}) vs. Lediga jobb (12m)${unitSuffix} — ${regName}`;

        let chartItems = [...matchRows].sort((a, b) => b.arbCur - a.arbCur).slice(0, 12);
        if (selectedOmr && selectedOmr !== "Totalt" && !chartItems.some(x => x.omr === selectedOmr)) {
            const found = matchRows.find(x => x.omr === selectedOmr);
            if (found) chartItems[chartItems.length - 1] = found;
        }

        const isHighlighted = omr => selectedOmr && selectedOmr !== "Totalt" && omr === selectedOmr;
        const hasHighlight = selectedOmr && selectedOmr !== "Totalt";

        const matchDatasets = [
            {
                label: `${regName}: Inskrivna arbetslösa (${refMonth})`,
                data: chartItems.map(r => r.arbCur),
                backgroundColor: chartItems.map(r =>
                    isHighlighted(r.omr) ? THEME.coral : (hasHighlight ? "rgba(200, 75, 49, 0.35)" : THEME.coral)
                ),
                borderColor: chartItems.map(r => isHighlighted(r.omr) ? THEME.teal900 : "transparent"),
                borderWidth: chartItems.map(r => isHighlighted(r.omr) ? 2 : 0),
                borderRadius: 3
            },
            {
                label: `${regName}: Lediga jobb (${startWinM}–${endWinM})`,
                data: chartItems.map(r => r.jobs12),
                backgroundColor: chartItems.map(r =>
                    isHighlighted(r.omr) ? THEME.yellow500 : (hasHighlight ? "rgba(0, 102, 114, 0.35)" : THEME.teal700)
                ),
                borderColor: chartItems.map(r => isHighlighted(r.omr) ? THEME.teal900 : "transparent"),
                borderWidth: chartItems.map(r => isHighlighted(r.omr) ? 2 : 0),
                borderRadius: 3
            }
        ];

        if (cmpName) {
            matchDatasets.push({
                label: `${cmpName}: Inskrivna arbetslösa (${refMonth})`,
                data: chartItems.map(r => r.cmpArbCur),
                backgroundColor: "rgba(200, 75, 49, 0.22)",
                borderColor: THEME.coral,
                borderWidth: 1.5,
                borderRadius: 3
            });
            matchDatasets.push({
                label: `${cmpName}: Lediga jobb (${startWinM}–${endWinM})`,
                data: chartItems.map(r => r.cmpJobs12),
                backgroundColor: "rgba(0, 102, 114, 0.18)",
                borderColor: THEME.teal800,
                borderWidth: 1.5,
                borderRadius: 3
            });
        }

        const decimals = scaleMode === "ABS" ? 0 : 1;
        if (this.matchChart) this.matchChart.destroy();
        this.matchChart = new Chart(document.getElementById("matchingChartCanvas"), {
            type: "bar",
            data: {
                labels: chartItems.map(r => isHighlighted(r.omr) ? `★ ${r.omr}` : r.omr),
                datasets: matchDatasets
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: "index", intersect: false },
                plugins: {
                    legend: { position: "top", labels: { usePointStyle: true, boxWidth: 10 } },
                    tooltip: {
                        callbacks: {
                            label: ctx => {
                                const v = ctx.parsed.y;
                                if (v === null || v === undefined) return `${ctx.dataset.label}: –`;
                                return `${ctx.dataset.label}: ${Number(v).toLocaleString("sv-SE", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
                            }
                        }
                    }
                },
                scales: {
                    x: {
                        grid: { display: false },
                        ticks: {
                            maxRotation: 35,
                            font: {
                                size: 11,
                                weight: ctx => {
                                    const lbl = ctx.tick && ctx.tick.label ? String(ctx.tick.label) : "";
                                    return lbl.startsWith("★ ") ? "bold" : "normal";
                                }
                            }
                        }
                    },
                    y: { beginAtZero: true, grid: { color: "#ebf1f2" } }
                }
            }
        });

        document.getElementById("titleMatchTable").textContent =
            `Matchningstabell per yrkesområde — månad ${refMonth} (${regName})`;
        this.renderMatchTable(selectedOmr, scaleMode);

        const totArbRows = AppData.arbByRegOmr.get(`${kod}|Totalt`) || [];
        const latestTotArb = totArbRows.find(r => r.manad === refMonth) || totArbRows[totArbRows.length - 1];
        const totJobs12Raw = Array.from(jobsByOmr.values()).reduce((a, b) => a + b, 0);
        const totJobs12Disp = this.fmtScaleVal(App.scaleValue(totJobs12Raw, kod, endWinM, scaleMode), scaleMode);
        const totArbDisp = latestTotArb
            ? this.fmtScaleVal(App.scaleValue(latestTotArb._arb, kod, latestTotArb.manad, scaleMode), scaleMode)
            : "–";

        document.getElementById("matchFootnote").innerHTML = latestTotArb
            ? `<strong>Total inskrivna arbetslösa (${latestTotArb.manad}):</strong> ${totArbDisp} i ${regName} • ` +
              `<strong>Summa lediga jobb per område (${startWinM}–${endWinM}):</strong> ${totJobs12Disp}${unitSuffix}.`
            : "";
    },

    sortByColumn(key) {
        if (this.sortKey === key) {
            this.sortDir = this.sortDir === "desc" ? "asc" : "desc";
        } else {
            this.sortKey = key;
            this.sortDir = key === "omr" ? "asc" : "desc";
        }
        this.renderMatchTable(App.state.yrkesomrade, App.state.scale);
    },

    renderMatchTable(selectedOmr, scaleMode) {
        const dirMul = this.sortDir === "asc" ? 1 : -1;
        const sorted = [...this.lastMatchRows].sort((a, b) => {
            if (this.sortKey === "omr") {
                return a.omr.localeCompare(b.omr, "sv") * dirMul;
            }
            const av = a[this.sortKey] ?? -Infinity;
            const bv = b[this.sortKey] ?? -Infinity;
            return (av - bv) * dirMul;
        });

        const arrow = col => this.sortKey === col ? (this.sortDir === "asc" ? " ▲" : " ▼") : "";
        const thead = document.querySelector("#tab-matchning .data-table thead");
        if (thead) {
            thead.innerHTML = `
                <tr>
                    <th class="sortable-th" onclick="Tab3.sortByColumn('omr')">Yrkesområde${arrow("omr")}</th>
                    <th class="num sortable-th" onclick="Tab3.sortByColumn('arbCur')">Arbetslösa (vald mån)${arrow("arbCur")}</th>
                    <th class="num sortable-th" onclick="Tab3.sortByColumn('diff12')">Förändring 12m (antal)${arrow("diff12")}</th>
                    <th class="num sortable-th" onclick="Tab3.sortByColumn('pct12')">Förändring 12m (%)${arrow("pct12")}</th>
                    <th class="num sortable-th" onclick="Tab3.sortByColumn('jobs12')">Lediga jobb (12m)${arrow("jobs12")}</th>
                    <th class="num sortable-th" onclick="Tab3.sortByColumn('arbPer100Jobs')">Arb.lösa per 100 jobb (12m)${arrow("arbPer100Jobs")}</th>
                </tr>
            `;
        }

        document.getElementById("matchTableBody").innerHTML = sorted.map(r => {
            const sign = r.diff12Raw > 0 ? "+" : "";
            const isSel = selectedOmr && selectedOmr !== "Totalt" && r.omr === selectedOmr;
            const safe = r.omr.replace(/'/g, "\\'");
            return `
                <tr class="clickable-row ${isSel ? "selected-row" : ""}" onclick="App.selectField('${safe}')" title="Klicka för att markera ${r.omr}">
                    <td><strong>${r.omr}</strong></td>
                    <td class="num">${this.fmtScaleVal(r.arbCur, scaleMode)}</td>
                    <td class="num">${r.diff12 !== null ? sign + this.fmtScaleVal(r.diff12, scaleMode) : "–"}</td>
                    <td class="num">${r.pct12 !== null ? sign + this.fmtDec(r.pct12, 1) + " %" : "–"}</td>
                    <td class="num">${this.fmtScaleVal(r.jobs12, scaleMode)}</td>
                    <td class="num">${r.arbPer100Jobs !== null ? this.fmtDec(r.arbPer100Jobs, 0) : "–"}</td>
                </tr>
            `;
        }).join("");
    },

    exportUnempSeriesPNG() {
        if (!this.lastUnempRows.length) return;
        const st = App.state;
        const kod = st.kommun;
        const regName = App.getRegionName(kod);
        const cmpKod = st.compare && st.compare !== "NONE" ? st.compare : null;
        const cmpName = cmpKod ? App.getRegionName(cmpKod) : null;
        const omr = st.yrkesomrade;
        const scaleMode = st.scale;

        const months = this.lastUnempRows.map(r => r.manad);
        const vals = this.lastUnempRows.map(r => App.scaleValue(r._arb, kod, r.manad, scaleMode));
        const r12Vals = this.lastUnempRows.map(r => App.scaleValue(r._r12Arb, kod, r.manad, scaleMode));

        const datasets = [
            {
                type: "line",
                label: `${regName} – R12 snitt`,
                data: r12Vals,
                borderColor: THEME.coral,
                backgroundColor: THEME.coral,
                borderWidth: 3,
                pointRadius: 0,
                tension: 0.25,
                order: 1
            }
        ];

        let cmpR12Aligned = [];
        if (cmpKod) {
            const cmpAll = AppData.arbByRegOmr.get(`${cmpKod}|${omr}`) || [];
            const cmpMap = new Map(cmpAll.map(r => [r.manad, r]));
            cmpR12Aligned = months.map(m => {
                const cr = cmpMap.get(m);
                return cr ? App.scaleValue(cr._r12Arb, cmpKod, m, scaleMode) : null;
            });
            datasets.push({
                type: "line",
                label: `${cmpName} – R12 snitt`,
                data: cmpR12Aligned,
                borderColor: THEME.teal800,
                backgroundColor: THEME.teal800,
                borderDash: [6, 4],
                borderWidth: 2.6,
                pointRadius: 0,
                tension: 0.25,
                order: 2
            });
        }

        datasets.push({
            type: "bar",
            label: `${regName} – inskrivna / månad`,
            data: vals,
            backgroundColor: THEME.coralLight,
            borderColor: THEME.coral,
            borderWidth: 0.8,
            order: 3
        });

        const numericVals = [...vals, ...r12Vals, ...cmpR12Aligned].filter(v => typeof v === "number" && Number.isFinite(v));
        const minNum = numericVals.length ? Math.min(...numericVals) : 0;
        const yMin = this.capUnempAxis ? Math.max(0, +(minNum * 0.85).toFixed(2)) : 0;

        const cmpSubPart = cmpName ? ` vs. ${cmpName}` : "";
        const sourceText = scaleMode === "ABS"
            ? "Källa: Arbetsförmedlingen (inskrivna arbetslösa) • Bearbetning: Analys & Utredning, Linköpings kommun"
            : "Källa: Arbetsförmedlingen (inskrivna arbetslösa) & SCB • Bearbetning: Analys & Utredning, Linköpings kommun";

        ExportUtils.exportChartJSPNG({
            chartConfigBuilder: () => ({
                type: "bar",
                data: { labels: months, datasets },
                options: {
                    plugins: { legend: { position: "top", labels: { usePointStyle: true, boxWidth: 10 } } },
                    scales: {
                        x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 16 } },
                        y: { min: yMin, beginAtZero: !this.capUnempAxis, grid: { color: "#ebf1f2" } }
                    }
                }
            }),
            title: document.getElementById("titleUnempSeries").textContent,
            subtitle: `Arbetsförmedlingen • ${regName}${cmpSubPart} (${omr})`,
            sourceText,
            filename: `inskrivna_arbetslosa_${regName}${cmpName ? "_vs_" + cmpName : ""}_${omr}`
        });
    },

    exportUnempSeriesCSV() {
        const st = App.state;
        const regName = App.getRegionName(st.kommun);
        const cmpKod = st.compare && st.compare !== "NONE" ? st.compare : null;
        const cmpName = cmpKod ? App.getRegionName(cmpKod) : null;

        if (cmpKod && this.lastCmpUnempRows.length === this.lastUnempRows.length) {
            const headers = [
                "Manad", "Kommun", "Yrkesomrade", "Inskrivna_arbetslosa", "R12_arbetslosa",
                `Jamforelse_${cmpName}_inskrivna`, `Jamforelse_${cmpName}_R12`
            ];
            const rows = this.lastUnempRows.map((r, i) => {
                const cr = this.lastCmpUnempRows[i];
                return [
                    r.manad, regName, r.yrkesomrade, r._arb, r._r12Arb ?? "",
                    cr ? cr._arb : "", cr ? (cr._r12Arb ?? "") : ""
                ];
            });
            ExportUtils.downloadCSV(headers, rows, `arbetslosa_tidsserie_${regName}_vs_${cmpName}.csv`);
            return;
        }

        const headers = ["Manad", "Kommun", "Yrkesomrade", "Inskrivna_arbetslosa", "R12_arbetslosa"];
        const rows = this.lastUnempRows.map(r => [r.manad, regName, r.yrkesomrade, r._arb, r._r12Arb ?? ""]);
        ExportUtils.downloadCSV(headers, rows, `arbetslosa_tidsserie_${regName}.csv`);
    },

    exportMatchingPNG() {
        if (!this.lastMatchRows.length || !this.matchChart) return;
        const st = App.state;
        const regName = App.getRegionName(st.kommun);
        const cmpKod = st.compare && st.compare !== "NONE" ? st.compare : null;
        const cmpName = cmpKod ? App.getRegionName(cmpKod) : null;

        const clonedLabels = [...(this.matchChart.data.labels || [])];
        const clonedDatasets = (this.matchChart.data.datasets || []).map(ds => ({
            ...ds,
            data: [...(ds.data || [])],
            backgroundColor: Array.isArray(ds.backgroundColor) ? [...ds.backgroundColor] : ds.backgroundColor,
            borderColor: Array.isArray(ds.borderColor) ? [...ds.borderColor] : ds.borderColor,
            borderWidth: Array.isArray(ds.borderWidth) ? [...ds.borderWidth] : ds.borderWidth
        }));

        ExportUtils.exportChartJSPNG({
            chartConfigBuilder: () => ({
                type: "bar",
                data: {
                    labels: clonedLabels,
                    datasets: clonedDatasets
                },
                options: {
                    plugins: { legend: { position: "top", labels: { usePointStyle: true, boxWidth: 10 } } },
                    scales: {
                        x: { grid: { display: false }, ticks: { maxRotation: 35, font: { size: 11 } } },
                        y: { beginAtZero: true, grid: { color: "#ebf1f2" } }
                    }
                }
            }),
            title: document.getElementById("titleMatchingBar").textContent,
            subtitle: document.getElementById("subMatchingBar")?.textContent || document.getElementById("badgeMatchPeriod")?.textContent || "",
            sourceText: "Källa: Arbetsförmedlingen (inskrivna arbetslösa & Historiska platsannonser/JobTech) & SCB • Bearbetning: Analys & Utredning, Linköpings kommun",
            filename: `matchning_utbud_efterfragan_${regName}${cmpName ? "_vs_" + cmpName : ""}`
        });
    },

    exportMatchingCSV() {
        const regName = App.getRegionName(App.state.kommun);
        const headers = ["Yrkesomrade", "Kommun", "Arbetslosa_vald_man", "Forandring_12m", "Forandring_12m_pct", "Lediga_jobb_12m", "Arbetslosa_per_100_jobb"];
        const rows = this.lastMatchRows.map(r => [
            r.omr, regName, r.arbCurRaw, r.diff12Raw ?? "", r.pct12 !== null ? r.pct12.toFixed(1) : "",
            r.jobs12Raw, r.arbPer100Jobs !== null ? r.arbPer100Jobs.toFixed(1) : ""
        ]);
        ExportUtils.downloadCSV(headers, rows, `matchning_${regName}.csv`);
    }
};

window.Tab3 = Tab3;
