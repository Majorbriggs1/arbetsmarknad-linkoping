/* ==========================================================================
   FLIK 5: REKRYTERANDE ARBETSGIVARE (Lazy-loadad data_arbetsgivare.csv)
   - Topp 50 rekryterande arbetsgivare per kommun, period, yrkesområde & sektor
   - Detaljerat sektorfilter (sektor & sektor_detalj) + sommarjobbsfilter + fritextsökning
   - Automatisk namnsammanslagning (case-insensitive + AB/Aktiebolag) mot dubbletter
   - Diagram över fördelning per sektor/detaljsektor + sorterbar tabell
   ========================================================================== */

const Tab5 = {
    sectorChart: null,
    topEmpChart: null,
    lastRows: [],
    sortKey: "jobs",
    sortDir: "desc",

    fmtInt(v) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return Math.round(v).toLocaleString("sv-SE");
    },

    fmtDec(v, d = 1) {
        if (v === null || v === undefined || Number.isNaN(v)) return "–";
        return Number(v).toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d });
    },

    formatPeriodLabel(p) {
        const s = String(p || "").trim();
        const m = s.match(/^R12_(\d{4})_(\d{2})_(\d{4})_(\d{2})$/);
        if (m) return `R12 (${m[1]}-${m[2]}–${m[3]}-${m[4]})`;
        return s;
    },

    // Normaliserar arbetsgivarnamn för att slå ihop dubbletter som:
    // "Linköpings kommun" / "LINKÖPINGS KOMMUN"
    // "SAAB AB" / "SAAB AKTIEBOLAG"
    // "Linköpings Universitet" / "LINKÖPINGS UNIVERSITET"
    normalizeEmployerKey(name) {
        let s = String(name || "Ej angiven arbetsgivare")
            .trim()
            .toLowerCase()
            .replace(/\s+/g, " ");
        // Slå ihop "aktiebolag" och "ab" i slutet av bolagsnamn
        s = s.replace(/\s+aktiebolag\b/g, " ab");
        // Ta bort avslutande punkt/komma
        s = s.replace(/[.,;]+$/g, "").trim();
        return s;
    },

    // Väljer snyggaste visningsnamnet (föredrar blandade gemener/versaler framför HELA VERSALER)
    pickDisplayName(existingName, candidateName) {
        const isAllUpper = str => str === str.toUpperCase() && str !== str.toLowerCase();
        if (isAllUpper(existingName) && !isAllUpper(candidateName)) return candidateName;
        if (!isAllUpper(existingName) && isAllUpper(candidateName)) return existingName;
        return candidateName.length < existingName.length ? candidateName : existingName;
    },

    populateControls() {
        const periodSel = document.getElementById("selAgPeriod");
        const sektorSel = document.getElementById("selAgSektor");
        if (!AppData.arbetsgivareLoaded) return;

        if (periodSel && periodSel.options.length === 0) {
            const periods = Array.from(new Set(AppData.arbetsgivare.map(r => r.period).filter(Boolean)))
                .sort((a, b) => {
                    const aR12 = a.startsWith("R12_") ? 0 : 1;
                    const bR12 = b.startsWith("R12_") ? 0 : 1;
                    if (aR12 !== bR12) return aR12 - bR12;
                    return b.localeCompare(a);
                });
            periodSel.innerHTML = periods.map(p => `<option value="${p}">${this.formatPeriodLabel(p)}</option>`).join("");
        }

        if (sektorSel && sektorSel.options.length === 0) {
            const sectors = Array.from(new Set(AppData.arbetsgivare.map(r => r.sektor).filter(Boolean)))
                .sort((a, b) => a.localeCompare(b, "sv"));
            sektorSel.innerHTML = `<option value="Totalt" selected>Alla sektorer</option>` +
                sectors.map(s => `<option value="${s}">${s}</option>`).join("");
        }
    },

    render() {
        const statusEl = document.getElementById("badgeAgStatus");
        if (!AppData.arbetsgivareLoaded) {
            if (statusEl) statusEl.textContent = "Laddar arbetsgivardata…";
            return;
        }
        this.populateControls();

        const st = App.state;
        const kod = st.kommun;
        const regName = App.getRegionName(kod);
        const omr = st.yrkesomrade;
        const period = document.getElementById("selAgPeriod")?.value || "";
        const sektor = document.getElementById("selAgSektor")?.value || "Totalt";
        const sommarMode = document.getElementById("selAgSommar")?.value || "ALL";
        const search = (document.getElementById("inpAgSearch")?.value || "").trim().toLowerCase();

        const baseFiltered = AppData.arbetsgivare.filter(r => {
            if (r.kommun_kod !== kod) return false;
            if (period && r.period !== period) return false;
            if (sektor !== "Totalt" && r.sektor !== sektor) return false;
            if (sommarMode === "NO_SUMMER" && r.ar_sommarjobb === "Ja") return false;
            if (sommarMode === "ONLY_SUMMER" && r.ar_sommarjobb !== "Ja") return false;
            return true;
        });

        let filtered;
        if (omr === "Totalt") {
            const hasTotRows = baseFiltered.some(r => r.yrkesomrade === "Totalt");
            filtered = hasTotRows
                ? baseFiltered.filter(r => r.yrkesomrade === "Totalt")
                : baseFiltered.filter(r => r.yrkesomrade !== "Totalt");
        } else {
            filtered = baseFiltered.filter(r => r.yrkesomrade === omr);
        }

        // Aggregera per normaliserat arbetsgivarnamn (slår ihop dubbletter)
        const agMap = new Map();
        const sekDetMap = new Map();
        let totalJobs = 0;
        let totalAds = 0;

        for (const r of filtered) {
            const rawName = String(r.arbetsgivare || "Ej angiven arbetsgivare").trim();
            totalJobs += r._jobs;
            totalAds += r._ads;
            sekDetMap.set(r.sektor_detalj, (sekDetMap.get(r.sektor_detalj) || 0) + r._jobs);

            if (search && !rawName.toLowerCase().includes(search) && !String(r.sektor_detalj || "").toLowerCase().includes(search)) {
                continue;
            }

            const normKey = `${this.normalizeEmployerKey(rawName)}||${r.sektor}||${r.sektor_detalj}`;
            if (!agMap.has(normKey)) {
                agMap.set(normKey, {
                    arbetsgivare: rawName,
                    sektor: r.sektor,
                    sektor_detalj: r.sektor_detalj,
                    jobs: 0,
                    ads: 0
                });
            }
            const item = agMap.get(normKey);
            item.arbetsgivare = this.pickDisplayName(item.arbetsgivare, rawName);
            item.jobs += r._jobs;
            item.ads += r._ads;
        }

        const rows = Array.from(agMap.values()).map(r => ({
            ...r,
            sharePct: totalJobs > 0 ? (r.jobs / totalJobs) * 100 : 0
        }));

        this.lastRows = rows;
        const periodLbl = period ? this.formatPeriodLabel(period) : "alla perioder";
        if (statusEl) statusEl.textContent = `${rows.length} arbetsgivare • ${periodLbl}`;

        document.getElementById("titleAgSector").textContent =
            `Lediga jobb per detaljerad sektor — ${regName} (${periodLbl})`;
        document.getElementById("subAgSector").textContent =
            `${omr === "Totalt" ? "Alla yrkesområden" : omr} • Totalt ${this.fmtInt(totalJobs)} lediga jobb (${this.fmtInt(totalAds)} annonser)`;

        // Diagram 1: Sektorfördelning
        const sekEntries = Array.from(sekDetMap.entries()).sort((a, b) => b[1] - a[1]);
        if (this.sectorChart) this.sectorChart.destroy();
        this.sectorChart = new Chart(document.getElementById("agSectorCanvas"), {
            type: "bar",
            data: {
                labels: sekEntries.map(e => e[0]),
                datasets: [{
                    label: "Lediga jobb",
                    data: sekEntries.map(e => e[1]),
                    backgroundColor: sekEntries.map((_, i) => i === 0 ? THEME.yellow500 : THEME.teal700),
                    borderColor: sekEntries.map((_, i) => i === 0 ? THEME.teal900 : "transparent"),
                    borderWidth: sekEntries.map((_, i) => i === 0 ? 1.5 : 0),
                    borderRadius: 4
                }]
            },
            options: {
                indexAxis: "y",
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    x: { beginAtZero: true, grid: { color: "#ebf1f2" } },
                    y: { grid: { display: false }, ticks: { autoSkip: false, font: { size: 11 } } }
                }
            }
        });

        // Diagram 2: Topp 12 arbetsgivare
        const top12 = [...rows].sort((a, b) => b.jobs - a.jobs).slice(0, 12);
        document.getElementById("titleAgTopChart").textContent =
            `Topp 12 rekryterande arbetsgivare — ${regName} (${periodLbl})`;
        document.getElementById("subAgTopChart").textContent =
            `${omr === "Totalt" ? "Alla yrkesområden" : omr}${sektor !== "Totalt" ? " • " + sektor : ""}`;

        if (this.topEmpChart) this.topEmpChart.destroy();
        this.topEmpChart = new Chart(document.getElementById("agTopCanvas"), {
            type: "bar",
            data: {
                labels: top12.map(r => r.arbetsgivare.length > 34 ? r.arbetsgivare.slice(0, 33) + "…" : r.arbetsgivare),
                datasets: [{
                    label: "Lediga jobb",
                    data: top12.map(r => r.jobs),
                    backgroundColor: THEME.teal700,
                    borderRadius: 4
                }]
            },
            options: {
                indexAxis: "y",
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    x: { beginAtZero: true, grid: { color: "#ebf1f2" } },
                    y: { grid: { display: false }, ticks: { autoSkip: false, font: { size: 11 } } }
                }
            }
        });

        document.getElementById("agGuideSummary").innerHTML =
            `Visar <strong>${regName}</strong> för period <strong>${periodLbl}</strong> (${omr === "Totalt" ? "alla yrkesområden" : omr}). Totalt <strong>${this.fmtInt(totalJobs)}</strong> lediga jobb i <strong>${this.fmtInt(totalAds)}</strong> annonser.`;

        this.renderTable();
    },

    sortBy(key) {
        if (this.sortKey === key) {
            this.sortDir = this.sortDir === "desc" ? "asc" : "desc";
        } else {
            this.sortKey = key;
            this.sortDir = (key === "arbetsgivare" || key === "sektor_detalj") ? "asc" : "desc";
        }
        this.renderTable();
    },

    renderTable() {
        const dirMul = this.sortDir === "asc" ? 1 : -1;
        const sorted = [...this.lastRows].sort((a, b) => {
            if (typeof a[this.sortKey] === "string") {
                return a[this.sortKey].localeCompare(b[this.sortKey], "sv") * dirMul;
            }
            return ((a[this.sortKey] || 0) - (b[this.sortKey] || 0)) * dirMul;
        });

        const arrow = col => this.sortKey === col ? (this.sortDir === "asc" ? " ▲" : " ▼") : "";
        const thead = document.getElementById("agTableHead");
        if (thead) {
            thead.innerHTML = `
                <tr>
                    <th style="width:40px;">#</th>
                    <th class="sortable-th" onclick="Tab5.sortBy('arbetsgivare')">Arbetsgivare${arrow("arbetsgivare")}</th>
                    <th class="sortable-th" onclick="Tab5.sortBy('sektor')">Sektor${arrow("sektor")}</th>
                    <th class="sortable-th" onclick="Tab5.sortBy('sektor_detalj')">Detaljerad sektor${arrow("sektor_detalj")}</th>
                    <th class="num sortable-th" onclick="Tab5.sortBy('jobs')">Lediga jobb${arrow("jobs")}</th>
                    <th class="num sortable-th" onclick="Tab5.sortBy('ads')">Annonser${arrow("ads")}</th>
                    <th class="num sortable-th" onclick="Tab5.sortBy('sharePct')">Andel av total${arrow("sharePct")}</th>
                </tr>
            `;
        }

        document.getElementById("agTableBody").innerHTML = sorted.slice(0, 50).map((r, i) => `
            <tr>
                <td>${i + 1}</td>
                <td><strong>${r.arbetsgivare}</strong></td>
                <td>${r.sektor}</td>
                <td>${r.sektor_detalj}</td>
                <td class="num">${this.fmtInt(r.jobs)}</td>
                <td class="num">${this.fmtInt(r.ads)}</td>
                <td class="num">${this.fmtDec(r.sharePct, 1)} %</td>
            </tr>
        `).join("") || `<tr><td colspan="7">Inga arbetsgivare matchar valt filter.</td></tr>`;
    },

    exportCSV() {
        const regName = App.getRegionName(App.state.kommun);
        const period = document.getElementById("selAgPeriod")?.value || "";
        const headers = ["Kommun", "Period", "Arbetsgivare", "Sektor", "Sektor_detalj", "Lediga_jobb", "Annonser", "Andel_pct"];
        const rows = this.lastRows
            .sort((a, b) => b.jobs - a.jobs)
            .slice(0, 50)
            .map(r => [regName, period, r.arbetsgivare, r.sektor, r.sektor_detalj, r.jobs, r.ads, r.sharePct.toFixed(2)]);
        ExportUtils.downloadCSV(headers, rows, `rekryterande_arbetsgivare_${regName}_${period}.csv`);
    }
};

window.Tab5 = Tab5;
