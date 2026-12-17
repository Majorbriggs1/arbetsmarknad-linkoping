/* ==========================================================================
   FLIK 4: YRKEN & UTBILDNINGSNIVÅ (SSYK-4 & SSYK-3 Anställda)
   - Val av SSYK-4-yrke uppdaterar valt yrkesområde direkt för sammanhängande vy
   - Utbildningsnivå bygger på SSYK-kvalifikationsklassningen (100 % täckning)
   - Rekryteringstryck mot faktiskt anställda i kommunen (SCB BAS SSYK-3)
   ========================================================================== */

const Tab4 = {
    occChart: null,
    eduChart: null,
    lastOccSeries: null,
    lastEduSeries: null,
    lastOccRows: [],
    lastEmpRows: [],
    selectedSsyk: "",

    fmtInt(v) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return Math.round(v).toLocaleString("sv-SE");
    },

    fmtDec(v, d = 1) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return Number(v).toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d });
    },

    populateControls() {
        const yrSel = document.getElementById("selEmpYear");
        if (yrSel && AppData.empYears.length && yrSel.options.length === 0) {
            yrSel.innerHTML = AppData.empYears.map(y => `<option value="${y}">${y}</option>`).join("");
        }
    },

    getAllOccupationsForRegion(kod) {
        const map = new Map();
        for (const r of AppData.yrken12m) {
            if (r.kommun_kod !== kod) continue;
            const ssyk = r._ssyk || String(r.ssyk_kod || "").trim().padStart(4, "0");
            const namn = r._yrkeNamn || String(r.yrke_namn || "Okänt yrke").trim();
            const rowOmr = r._omr || r.yrkesomrade || "Okänt / ej yrkesbestämt";
            if (!ssyk || ssyk === "0000" || namn.toLowerCase().includes("okänt")) continue;

            if (!map.has(ssyk)) {
                map.set(ssyk, { ssyk, namn, omr: rowOmr, jobs: 0, ads: 0 });
            }
            const o = map.get(ssyk);
            o.jobs += (r._jobs || 0);
            o.ads += (r._ads || 0);
        }

        const hasAnyJobs = Array.from(map.values()).some(x => x.jobs > 0 || x.ads > 0);
        if (!hasAnyJobs && AppData.yrkenTsLoaded && AppData.yrkenTidsserier.length) {
            const regRows = AppData.yrkenTidsserier.filter(r => r.kommun_kod === kod);
            const allM = Array.from(new Set(regRows.map(r => r.manad))).sort();
            const last12 = new Set(allM.slice(-12));
            for (const r of regRows) {
                if (!last12.has(r.manad)) continue;
                const ssyk = String(r.ssyk_kod || "").trim().padStart(4, "0");
                const namn = String(r.yrke_namn || ssyk).trim();
                const rowOmr = String(r.yrkesomrade || "Okänt / ej yrkesbestämt").trim();
                if (!ssyk || ssyk === "0000") continue;
                if (!map.has(ssyk)) map.set(ssyk, { ssyk, namn, omr: rowOmr, jobs: 0, ads: 0 });
                const o = map.get(ssyk);
                o.jobs += (r._jobs || 0);
                o.ads += (r._ads || 0);
            }
        }

        return Array.from(map.values()).sort((a, b) => b.jobs - a.jobs || b.ads - a.ads);
    },

    getOccupationsForFilter(kod, omr) {
        const allOcc = this.getAllOccupationsForRegion(kod);
        if (omr === "Totalt") return allOcc;
        return allOcc.filter(o => o.omr === omr);
    },

    syncOccupationSelect(occList) {
        const sel = document.getElementById("selOccCode");
        if (!sel) return;
        if (!occList.length) {
            sel.innerHTML = `<option value="">Inga yrken för urvalet</option>`;
            this.selectedSsyk = "";
            return;
        }
        if (!this.selectedSsyk || !occList.some(o => o.ssyk === this.selectedSsyk)) {
            this.selectedSsyk = occList[0].ssyk;
        }
        sel.innerHTML = occList.map(o =>
            `<option value="${o.ssyk}" ${o.ssyk === this.selectedSsyk ? "selected" : ""}>${o.ssyk} – ${o.namn} (${this.fmtInt(o.jobs)} jobb)</option>`
        ).join("");
        sel.value = this.selectedSsyk;
    },

    /**
     * När användaren väljer ett enskilt SSYK-4-yrke uppdateras även yrkesområdet
     * i huvudfiltret direkt så att alla vyer på fliken hänger ihop.
     */
    onOccSelectChange(val) {
        this.selectedSsyk = val || "";
        const st = App.state;
        const allOcc = this.getAllOccupationsForRegion(st.kommun);
        const picked = allOcc.find(o => o.ssyk === this.selectedSsyk);
        if (picked && picked.omr && picked.omr !== st.yrkesomrade && AppData.yrkesomraden.includes(picked.omr)) {
            st.yrkesomrade = picked.omr;
            document.getElementById("selYrkesomrade").value = picked.omr;
            document.getElementById("txtYrkesomrade").textContent = picked.omr;
            document.querySelectorAll("#menuYrkesomrade .custom-dd-item").forEach(el => {
                el.classList.toggle("active", el.dataset.val === picked.omr);
            });
        }
        this.render();
    },

    render() {
        this.populateControls();
        const st = App.state;
        const kod = st.kommun;
        const regName = App.getRegionName(kod);
        const omr = st.yrkesomrade;
        const empYear = document.getElementById("selEmpYear")?.value || AppData.empYears[0] || "2024";

        const occList = this.getOccupationsForFilter(kod, omr);
        this.lastOccRows = occList;
        this.syncOccupationSelect(occList);

        const activeOcc = occList.find(o => o.ssyk === this.selectedSsyk) || occList[0] || null;
        this.renderOccTimeSeries(kod, regName, this.selectedSsyk, st.period, st.scale);
        this.renderEducationChart(regName, omr, occList, activeOcc);
        this.renderOccTable(occList);
        this.renderEmpSsyk3Table(kod, regName, omr, empYear, occList);
    },

    renderOccTimeSeries(kod, regName, ssyk, periodMode, scaleMode) {
        const badge = document.getElementById("badgeOccLazy");
        if (!ssyk || !AppData.yrkenTsLoaded) {
            badge.textContent = AppData.yrkenTsLoaded ? "Inget yrke valt" : "Laddar yrkes-CSV…";
            return;
        }

        const matched = AppData.yrkenTidsserier.filter(r => r.kommun_kod === kod && r.ssyk_kod === ssyk);
        const occName = matched[0]?.yrke_namn || this.lastOccRows.find(o => o.ssyk === ssyk)?.namn || ssyk;
        badge.textContent = `SSYK ${ssyk} • ${matched.length} mån`;

        const mMap = new Map();
        for (const r of matched) {
            mMap.set(r.manad, { ads: r._ads, jobs: r._jobs });
        }
        const months = Array.from(mMap.keys()).sort();
        const rawJobs = months.map(m => mMap.get(m).jobs);
        const calcR12 = arr => arr.map((_, i) => {
            if (i < 11) return null;
            let s = 0;
            for (let k = i - 11; k <= i; k++) s += arr[k];
            return +(s / 12).toFixed(1);
        });
        const rawR12 = calcR12(rawJobs);

        let startIdx = 0;
        if (periodMode === "36M") startIdx = Math.max(0, months.length - 36);
        else if (periodMode === "24M") startIdx = Math.max(0, months.length - 24);

        const viewMonths = months.slice(startIdx);
        const viewJobs = viewMonths.map((m, idx) => App.scaleValue(rawJobs[startIdx + idx], kod, m, scaleMode));
        const viewR12 = viewMonths.map((m, idx) => App.scaleValue(rawR12[startIdx + idx], kod, m, scaleMode));

        this.lastOccSeries = { ssyk, occName, regName, months: viewMonths, jobs: viewJobs, r12: viewR12 };

        document.getElementById("titleOccSeries").textContent = `${occName} (${ssyk}) — ${regName}`;
        document.getElementById("subOccSeries").textContent = `Lediga jobb per månad & R12 (${viewMonths[0] || "–"}–${viewMonths[viewMonths.length - 1] || "–"})`;

        if (this.occChart) this.occChart.destroy();
        this.occChart = new Chart(document.getElementById("occSeriesCanvas"), {
            type: "line",
            data: {
                labels: viewMonths,
                datasets: [
                    {
                        type: "line",
                        label: "R12 snitt lediga jobb",
                        data: viewR12,
                        borderColor: THEME.teal800,
                        backgroundColor: THEME.teal800,
                        borderWidth: 3,
                        pointRadius: 0,
                        tension: 0.25,
                        order: 1
                    },
                    {
                        type: "bar",
                        label: "Lediga jobb / månad",
                        data: viewJobs,
                        backgroundColor: THEME.teal300,
                        borderColor: THEME.tealBorder,
                        borderWidth: 1,
                        order: 2
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: "index", intersect: false },
                plugins: { legend: { position: "top", labels: { usePointStyle: true, boxWidth: 10 } } },
                scales: {
                    x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 16 } },
                    y: { beginAtZero: true, grid: { color: "#ebf1f2" } }
                }
            }
        });
    },

    renderEducationChart(regName, omr, occList, activeOcc) {
        if (this.eduChart) this.eduChart.destroy();

        const qMap = new Map();
        for (const o of occList) {
            const q = App.ssykToQualification(o.ssyk).short;
            qMap.set(q, (qMap.get(q) || 0) + o.jobs);
        }
        const entries = Array.from(qMap.entries()).sort((a, b) => b[1] - a[1]);
        this.lastEduSeries = { mode: "SSYK_QUAL", entries };

        const activeQual = activeOcc ? App.ssykToQualification(activeOcc.ssyk).short : null;
        const scopeText = omr === "Totalt" ? "Alla yrkesområden" : omr;

        document.getElementById("titleEduChart").textContent =
            `Lediga jobb per SSYK-kvalifikationsnivå — ${regName}`;
        document.getElementById("subEduChart").textContent = activeQual
            ? `${scopeText} • Grund: SSYK-kvalifikationsklassning • Markerad nivå för valt yrke: ${activeQual}`
            : `${scopeText} • Grund: SSYK-kvalifikationsklassning (100 % täckning)`;

        this.eduChart = new Chart(document.getElementById("eduChartCanvas"), {
            type: "bar",
            data: {
                labels: entries.map(e => e[0] === activeQual ? `★ ${e[0]}` : e[0]),
                datasets: [{
                    label: "Lediga jobb (12m)",
                    data: entries.map(e => e[1]),
                    backgroundColor: entries.map(([k]) => k === activeQual ? THEME.yellow500 : THEME.teal700),
                    borderColor: entries.map(([k]) => k === activeQual ? THEME.teal900 : "transparent"),
                    borderWidth: entries.map(([k]) => k === activeQual ? 2 : 0),
                    borderRadius: 4
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    x: { grid: { display: false } },
                    y: { beginAtZero: true, grid: { color: "#ebf1f2" } }
                }
            }
        });
    },

    renderOccTable(occList) {
        const tbody = document.getElementById("occTableBody");
        tbody.innerHTML = occList.slice(0, 25).map(o => {
            const q = App.ssykToQualification(o.ssyk);
            const isSel = o.ssyk === this.selectedSsyk;
            return `
                <tr class="clickable-row ${isSel ? "selected-row" : ""}" onclick="Tab4.pickOccupation('${o.ssyk}')">
                    <td><strong>${o.ssyk}</strong></td>
                    <td><strong>${o.namn}</strong></td>
                    <td>${o.omr}</td>
                    <td><span class="qual-badge ${q.badgeClass}">${q.short}</span></td>
                    <td class="num">${this.fmtInt(o.jobs)}</td>
                    <td class="num">${this.fmtInt(o.ads)}</td>
                </tr>
            `;
        }).join("") || `<tr><td colspan="6">Inga yrkesrader för urvalet.</td></tr>`;
    },

    pickOccupation(ssyk) {
        this.selectedSsyk = ssyk;
        this.onOccSelectChange(ssyk);
    },

    renderEmpSsyk3Table(kod, regName, omr, empYear, occList) {
        let empList = AppData.empByRegYearSsyk3.get(`${kod}|${empYear}`) || [];
        if (!empList.length) {
            const altKey = Array.from(AppData.empByRegYearSsyk3.keys()).find(k => k.startsWith(`${kod}|`));
            if (altKey) empList = AppData.empByRegYearSsyk3.get(altKey) || [];
        }
        const jobsBy3 = new Map();
        for (const o of occList) {
            const s3 = o.ssyk.slice(0, 3);
            jobsBy3.set(s3, (jobsBy3.get(s3) || 0) + o.jobs);
        }

        const combined = empList
            .filter(e => omr === "Totalt" || e.omr === omr)
            .map(e => {
                const j12 = jobsBy3.get(e.ssyk3) || 0;
                const rate = e.emp > 0 ? (j12 / e.emp) * 100 : null;
                return { ...e, j12, rate };
            })
            .sort((a, b) => b.emp - a.emp);

        this.lastEmpRows = combined;
        document.getElementById("titleEmpSsyk3Table").textContent =
            `Anställda (${empYear}) & lediga jobb (12m) per SSYK-3 — ${regName}`;

        document.getElementById("empSsyk3Body").innerHTML = combined.slice(0, 20).map(r => `
            <tr>
                <td><strong>${r.ssyk3}</strong></td>
                <td><strong>${r.namn}</strong></td>
                <td>${r.omr}</td>
                <td class="num">${this.fmtInt(r.emp)}</td>
                <td class="num">${this.fmtInt(r.j12)}</td>
                <td class="num">${r.rate !== null ? this.fmtDec(r.rate, 1) : "–"}</td>
            </tr>
        `).join("") || `<tr><td colspan="6">Ingen SSYK-3-sysselsättningsdata tillgänglig för vald enhet.</td></tr>`;
    },

    exportOccSeriesPNG() {
        if (!this.lastOccSeries) return;
        ExportUtils.exportChartJSPNG({
            chartConfigBuilder: () => ({
                type: "line",
                data: {
                    labels: this.lastOccSeries.months,
                    datasets: [
                        { type: "line", label: "R12 snitt", data: this.lastOccSeries.r12, borderColor: THEME.teal800, borderWidth: 3, pointRadius: 0 },
                        { type: "bar", label: "Lediga jobb / månad", data: this.lastOccSeries.jobs, backgroundColor: THEME.teal300 }
                    ]
                },
                options: { scales: { y: { beginAtZero: true } } }
            }),
            title: document.getElementById("titleOccSeries").textContent,
            subtitle: document.getElementById("subOccSeries").textContent,
            filename: `yrke_${this.lastOccSeries.ssyk}_${this.lastOccSeries.regName}`
        });
    },

    exportOccSeriesCSV() {
        if (!this.lastOccSeries) return;
        const headers = ["Manad", "Kommun", "SSYK_kod", "Yrke", "Lediga_jobb", "R12_lediga_jobb"];
        const rows = this.lastOccSeries.months.map((m, i) => [
            m, this.lastOccSeries.regName, this.lastOccSeries.ssyk, this.lastOccSeries.occName,
            this.lastOccSeries.jobs[i], this.lastOccSeries.r12[i] ?? ""
        ]);
        ExportUtils.downloadCSV(headers, rows, `yrke_serie_${this.lastOccSeries.ssyk}_${this.lastOccSeries.regName}.csv`);
    },

    exportEduPNG() {
        if (!this.lastEduSeries) return;
        ExportUtils.exportChartJSPNG({
            chartConfigBuilder: () => ({
                type: "bar",
                data: {
                    labels: this.lastEduSeries.entries.map(e => e[0]),
                    datasets: [{ label: "Lediga jobb (12m)", data: this.lastEduSeries.entries.map(e => e[1]), backgroundColor: THEME.teal700 }]
                },
                options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } }
            }),
            title: document.getElementById("titleEduChart").textContent,
            subtitle: document.getElementById("subEduChart").textContent,
            filename: `kvalifikationsniva_ssyk_${App.getRegionName(App.state.kommun)}`
        });
    },

    exportEduCSV() {
        if (!this.lastEduSeries) return;
        const regName = App.getRegionName(App.state.kommun);
        ExportUtils.downloadCSV(
            ["Kommun", "Kvalifikationsniva_SSYK", "Lediga_jobb_12m"],
            this.lastEduSeries.entries.map(([k, v]) => [regName, k, v]),
            `kvalifikationsniva_ssyk_${regName}.csv`
        );
    },

    exportOccTableCSV() {
        const regName = App.getRegionName(App.state.kommun);
        const headers = ["SSYK_kod", "Yrke", "Yrkesomrade", "Kvalifikationsniva_SSYK", "Lediga_jobb_12m", "Annonser_12m"];
        const rows = this.lastOccRows.map(o => [
            o.ssyk, o.namn, o.omr, App.ssykToQualification(o.ssyk).short, o.jobs, o.ads
        ]);
        ExportUtils.downloadCSV(headers, rows, `yrken_12m_${regName}.csv`);
    },

    exportEmpSsyk3CSV() {
        const regName = App.getRegionName(App.state.kommun);
        const headers = ["SSYK3", "Yrkesgrupp", "Yrkesomrade", "Anstallda_dagbef", "Lediga_jobb_12m", "Jobb_per_100_anstallda"];
        const rows = this.lastEmpRows.map(r => [
            r.ssyk3, r.namn, r.omr, r.emp, r.j12, r.rate !== null ? r.rate.toFixed(1) : ""
        ]);
        ExportUtils.downloadCSV(headers, rows, `anstallda_ssyk3_${regName}.csv`);
    }
};

window.Tab4 = Tab4;
