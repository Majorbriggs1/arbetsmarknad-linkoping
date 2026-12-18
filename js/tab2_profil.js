/* ==========================================================================
   FLIK 2: ARBETSMARKNADSPROFIL & SPECIALISERING (ECharts Spindel + LQ + SNI)
   - Spindeldiagram för vald kommun vs referensgrupp (Anställda, Lediga jobb, Annonser)
   - Omvänt spindeldiagram med dynamisk skala även för mindre yrkesområden
   - Fullständigt LQ-diagram med alla yrkesområden (inkl. Kropps- och skönhetsvård)
   - SNI-branschspecialisering (LQ) & Krugmanindex mot riket
   ========================================================================== */

const Tab2 = {
    radarMunChart: null,
    radarRevChart: null,
    lqChart: null,
    sniLqChart: null,
    krugmanChart: null,
    lastRadarMunOpt: null,
    lastRadarRevOpt: null,
    lastLqRows: [],
    lastSniRows: [],
    lastKrugmanItems: [],

    getRefCodes(refGroup) {
        if (refGroup === "RIKET") return ["0000"];
        if (refGroup === "LAN05") return ["05"];
        if (refGroup === "TOP12") {
            return ["0180", "1480", "1280", "0380", "0580", "1880", "1980", "1283", "0581", "0680", "2480", "1281"]
                .filter(c => AppData.regions.has(c));
        }
        return ["0380", "0580", "1880", "1980", "1283", "0581", "0680", "2480", "1281"]
            .filter(c => AppData.regions.has(c));
    },

    getBasisLabel(basis, empYear) {
        if (basis === "ADS_12M") return "Antal annonser (senaste 12 mån)";
        if (basis === "JOBS_12M") return "Lediga jobb (senaste 12 mån)";
        return `Anställda i dagbefolkning (SCB BAS ${empYear})`;
    },

    getBasisShort(basis) {
        if (basis === "ADS_12M") return "Annonser (12m)";
        if (basis === "JOBS_12M") return "Lediga jobb (12m)";
        return "Anställda (SCB BAS)";
    },

    getFieldVolumesForRegion(kod, basis, empYear) {
        const map = new Map();
        const fields = [...AppData.yrkesomraden];
        if (!fields.includes("Kropps- och skönhetsvård")) {
            fields.push("Kropps- och skönhetsvård");
        }
        for (const omr of fields) map.set(omr, 0);

        if (basis === "EMP_SSYK3") {
            const yr = empYear || (AppData.empYears[0] || "2024");
            let foundAny = false;
            for (const omr of fields) {
                const v = AppData.empByRegYearOmr.get(`${kod}|${yr}|${omr}`) || 0;
                if (v > 0) foundAny = true;
                map.set(omr, v);
            }
            if (!foundAny) {
                const list = AppData.empByRegYearSsyk3.get(`${kod}|${yr}`) || [];
                for (const item of list) {
                    map.set(item.omr, (map.get(item.omr) || 0) + item.emp);
                }
            }
            return map;
        }

        const totalMonths = (AppData.tsTotalIndex.get(kod) || []).map(r => r.manad);
        const last12 = new Set(totalMonths.slice(-12));
        const useAds = basis === "ADS_12M";
        for (const r of (AppData.tsDetailByReg.get(kod) || [])) {
            if (!last12.has(r.manad)) continue;
            const sek = String(r.sektor || "").trim().toLowerCase();
            if (sek !== "totalt" && sek !== "alla" && sek !== "privat" && sek !== "offentlig") continue;
            const addVal = useAds ? (r._ads || 0) : (r._jobs || 0);
            map.set(r.yrkesomrade, (map.get(r.yrkesomrade) || 0) + addVal);
        }
        return map;
    },

    populateReverseDropdown() {
        const sel = document.getElementById("selReverseField");
        if (!sel || sel.options.length > 0) return;
        const fields = [...AppData.yrkesomraden];
        if (!fields.includes("Kropps- och skönhetsvård")) fields.push("Kropps- och skönhetsvård");
        const preferred = ["Data/IT", "Yrken med teknisk inriktning", "Hälso- och sjukvård", "Pedagogik", "Industriell tillverkning"];
        const ordered = [...preferred.filter(f => fields.includes(f)), ...fields.filter(f => !preferred.includes(f))];
        sel.innerHTML = ordered.map(f => `<option value="${f.replace(/"/g, "&quot;")}">${f}</option>`).join("");
    },

    render() {
        this.populateReverseDropdown();
        const st = App.state;
        const mainKod = st.kommun;
        const mainName = App.getRegionName(mainKod);
        const refGroup = document.getElementById("selRefGroup").value;
        const basis = document.getElementById("selProfileBasis").value;
        const revField = document.getElementById("selReverseField").value || AppData.yrkesomraden[0] || "Data/IT";
        const empYear = AppData.empYears[0] || "2024";

        const refCodes = this.getRefCodes(refGroup);
        const refLabel = document.getElementById("selRefGroup").selectedOptions[0]?.textContent || refGroup;
        const basisLong = this.getBasisLabel(basis, empYear);
        const basisShort = this.getBasisShort(basis);

        const mainVolMap = this.getFieldVolumesForRegion(mainKod, basis, empYear);
        const mainTotal = Array.from(mainVolMap.values()).reduce((a, b) => a + b, 0);

        const refVolMap = new Map();
        for (const omr of mainVolMap.keys()) refVolMap.set(omr, 0);
        for (const rc of refCodes) {
            const m = this.getFieldVolumesForRegion(rc, basis, empYear);
            for (const [omr, v] of m.entries()) {
                refVolMap.set(omr, (refVolMap.get(omr) || 0) + (v || 0));
            }
        }
        const refTotal = Array.from(refVolMap.values()).reduce((a, b) => a + b, 0);

        const rows = Array.from(mainVolMap.keys()).map(omr => {
            const vol = mainVolMap.get(omr) || 0;
            const refVol = refVolMap.get(omr) || 0;
            const shareMain = mainTotal > 0 ? (vol / mainTotal) * 100 : 0;
            const shareRef = refTotal > 0 ? (refVol / refTotal) * 100 : 0;
            const lq = shareRef > 0 ? (shareMain / shareRef) : 0;
            return { omr, vol, shareMain, shareRef, lq };
        }).sort((a, b) => b.lq - a.lq || b.shareMain - a.shareMain);

        this.lastLqRows = rows;

        // 1. Spindeldiagram kommunprofil
        const radarFields = [...rows]
            .sort((a, b) => Math.max(b.shareMain, b.shareRef) - Math.max(a.shareMain, a.shareRef))
            .slice(0, 10);

        const maxShareVal = Math.ceil(Math.max(
            6,
            ...radarFields.map(r => Math.max(r.shareMain, r.shareRef))
        ) * 1.15);

        const radarMunOpt = {
            tooltip: {
                trigger: "item",
                formatter: params => {
                    const vals = params.value || [];
                    const lines = radarFields.map((f, i) => `${f.omr}: <b>${Number(vals[i] || 0).toFixed(1).replace(".", ",")} %</b>`);
                    return `<b>${params.name}</b><br/>${lines.join("<br/>")}`;
                }
            },
            legend: {
                top: 0,
                data: [mainName, refLabel],
                textStyle: { fontSize: 12, color: THEME.teal900 }
            },
            radar: {
                radius: "63%",
                center: ["50%", "56%"],
                indicator: radarFields.map(r => ({
                    name: r.omr.length > 22 ? r.omr.slice(0, 21) + "…" : r.omr,
                    max: maxShareVal
                })),
                axisName: { color: THEME.teal900, fontSize: 11 }
            },
            series: [{
                type: "radar",
                data: [
                    {
                        value: radarFields.map(r => +r.shareMain.toFixed(1)),
                        name: mainName,
                        symbol: "circle",
                        symbolSize: 6,
                        lineStyle: { color: THEME.teal700, width: 2.8 },
                        itemStyle: { color: THEME.teal700 },
                        areaStyle: { color: "rgba(0, 102, 114, 0.24)" }
                    },
                    {
                        value: radarFields.map(r => +r.shareRef.toFixed(1)),
                        name: refLabel,
                        symbol: "diamond",
                        symbolSize: 6,
                        lineStyle: { color: THEME.yellow600, width: 2.2, type: "dashed" },
                        itemStyle: { color: THEME.yellow500 },
                        areaStyle: { color: "rgba(245, 196, 0, 0.14)" }
                    }
                ]
            }]
        };
        this.lastRadarMunOpt = radarMunOpt;

        const munDom = document.getElementById("radarMunicipalityEChart");
        if (!this.radarMunChart) this.radarMunChart = echarts.init(munDom);
        this.radarMunChart.setOption(radarMunOpt, true);
        this.radarMunChart.resize();

        // 2. Omvänd profil (följer vald referensgrupp: 9 större städer eller Topp 12)
        const revMetric = document.getElementById("selReverseMetric")?.value || "SHARE";
        const candidateKods = (refGroup === "TOP9_EX_BIG3")
            ? ["0580", "0581", "0380", "1281", "1980", "1880", "0680", "2480", "1283"].filter(c => AppData.regions.has(c))
            : ["0580", "0581", "0380", "1281", "1980", "1880", "0680", "2480", "1283", "0180", "1480", "1280"].filter(c => AppData.regions.has(c));

        const riketMap = this.getFieldVolumesForRegion("0000", basis, empYear);
        const riketTot = Array.from(riketMap.values()).reduce((a, b) => a + b, 0);
        const riketShare = riketTot > 0 ? ((riketMap.get(revField) || 0) / riketTot) * 100 : 0;

        const revItems = candidateKods.map(c => {
            const m = this.getFieldVolumesForRegion(c, basis, empYear);
            const tot = Array.from(m.values()).reduce((a, b) => a + b, 0);
            const v = m.get(revField) || 0;
            const share = tot > 0 ? (v / tot) * 100 : 0;
            const lqVal = riketShare > 0 ? +(share / riketShare).toFixed(2) : 0;
            return {
                kod: c,
                namn: App.getRegionName(c),
                share: +share.toFixed(2),
                lqVal,
                plotVal: revMetric === "LQ" ? lqVal : +share.toFixed(2)
            };
        });

        const benchPlotVal = revMetric === "LQ" ? 1.0 : +riketShare.toFixed(2);
        const benchLabel = revMetric === "LQ" ? "Riket (LQ = 1,00)" : `Riket (${riketShare.toFixed(1).replace(".", ",")} %)`;
        const peakRev = Math.max(revMetric === "LQ" ? 1.5 : 0.4, ...revItems.map(x => x.plotVal), benchPlotVal);
        const maxRev = peakRev < 2 ? +(peakRev * 1.25).toFixed(1) : Math.ceil(peakRev * 1.2);
        const splitNum = 3;

        const radarRevOpt = {
            tooltip: {
                trigger: "item",
                formatter: params => {
                    const vals = params.value || [];
                    const unit = revMetric === "LQ" ? "" : " %";
                    const lines = revItems.map((it, i) => `${it.namn}: <b>${Number(vals[i] || 0).toFixed(2).replace(".", ",")}${unit}</b>`);
                    return `<b>${params.name}</b><br/>${lines.join("<br/>")}`;
                }
            },
            legend: {
                top: 0,
                data: [revMetric === "LQ" ? `LQ (${revField})` : `Andel (%) – ${revField}`, benchLabel],
                textStyle: { fontSize: 12, color: THEME.teal900 }
            },
            radar: {
                radius: "58%",
                center: ["50%", "57%"],
                splitNumber: splitNum,
                indicator: revItems.map(x => ({ name: x.namn, max: maxRev })),
                axisName: { color: THEME.teal900, fontSize: 11 },
                axisLabel: { show: false }
            },
            series: [{
                type: "radar",
                data: [
                    {
                        value: revItems.map(x => x.plotVal),
                        name: revMetric === "LQ" ? `LQ (${revField})` : `Andel (%) – ${revField}`,
                        symbol: "circle",
                        symbolSize: 6,
                        lineStyle: { color: THEME.teal800, width: 2.5 },
                        itemStyle: { color: THEME.teal700 },
                        areaStyle: { color: "rgba(0, 136, 150, 0.24)" }
                    },
                    {
                        value: revItems.map(() => benchPlotVal),
                        name: benchLabel,
                        symbol: "none",
                        lineStyle: { color: THEME.coral, width: 2, type: "dashed" },
                        itemStyle: { color: THEME.coral }
                    }
                ]
            }]
        };
        this.lastRadarRevOpt = radarRevOpt;

        const revDom = document.getElementById("radarReverseEChart");
        if (!this.radarRevChart) this.radarRevChart = echarts.init(revDom);
        this.radarRevChart.setOption(radarRevOpt, true);
        this.radarRevChart.resize();

        // 3. LQ stapeldiagram (alla yrkesområden, inkl. Kropps- och skönhetsvård, full höjd på skärmen)
        const lqSortedAsc = [...rows].sort((a, b) => a.lq - b.lq || a.omr.localeCompare(b.omr, "sv"));
        if (this.lqChart) this.lqChart.destroy();
        this.lqChart = new Chart(document.getElementById("lqChartCanvas"), {
            type: "bar",
            data: {
                labels: lqSortedAsc.map(r => r.omr),
                datasets: [{
                    label: `Specialiseringsindex (${basisShort} vs ${refLabel})`,
                    data: lqSortedAsc.map(r => +r.lq.toFixed(2)),
                    backgroundColor: lqSortedAsc.map(r => r.lq >= 1.0 ? THEME.yellow500 : "rgba(92, 111, 123, 0.35)"),
                    borderColor: lqSortedAsc.map(r => r.lq >= 1.0 ? THEME.teal900 : "rgba(92, 111, 123, 0.55)"),
                    borderWidth: lqSortedAsc.map(r => r.lq >= 1.0 ? 1.4 : 1),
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
                            label: ctx => `LQ (${basisShort}): ${Number(ctx.parsed.x).toLocaleString("sv-SE", { minimumFractionDigits: 2 })}`
                        }
                    }
                },
                scales: {
                    x: { beginAtZero: true, grid: { color: "#ebf1f2" } },
                    y: { grid: { display: false }, ticks: { autoSkip: false, font: { size: 11 } } }
                }
            }
        });

        // Rubriker & tabell för yrkesområdes-LQ
        document.getElementById("titleRadarMunicipality").textContent =
            `${mainName} vs. ${refLabel} — Arbetsmarknadsprofil`;
        document.getElementById("subRadarMunicipality").textContent =
            `Urval: 10 största yrkesområdena • Underlag: ${basisLong} • Andel av totalen (%)`;
        document.getElementById("titleRadarReverse").textContent =
            `Omvänd profil: ${revField} i olika kommuner`;
        const revModeText = revMetric === "LQ" ? "Specialiseringskvot (LQ)" : "Andel av kommunens total (%)";
        document.getElementById("subRadarReverse").textContent =
            `${revModeText} • Underlag: ${basisLong} (max ${maxRev.toString().replace(".", ",")}${revMetric === "LQ" ? "" : " %"})`;
        document.getElementById("titleLQBar").textContent =
            `Specialiseringsindex (LQ) — ${mainName} vs. ${refLabel} (${basisShort})`;
        document.getElementById("titleLQTable").textContent =
            `Specialiseringstabell per yrkesområde — underlag: ${basisLong}`;

        const top3Spec = rows.slice(0, 3).map(r => `${r.omr} (LQ ${r.lq.toFixed(2).replace(".", ",")})`).join(", ");
        document.getElementById("profileGuideSummary").innerHTML =
            `Underlag: <strong>${basisLong}</strong>. I <strong>${mainName}</strong> är högsta specialisering mot <em>${refLabel}</em> inom: <strong>${top3Spec || "–"}</strong>.`;

        document.getElementById("lqTableBody").innerHTML = rows.map(r => `
            <tr>
                <td><strong>${r.omr}</strong></td>
                <td class="num">${Math.round(r.vol).toLocaleString("sv-SE")} (${basisShort})</td>
                <td class="num">${r.shareMain.toFixed(1).replace(".", ",")} %</td>
                <td class="num">${r.shareRef.toFixed(1).replace(".", ",")} %</td>
                <td class="num ${r.lq >= 1.05 ? "trend-up" : ""}"><strong>${r.lq.toFixed(2).replace(".", ",")}</strong></td>
            </tr>
        `).join("");

        // 4. SNI-bransch-LQ & Krugmanindex (om data/data_sni_dagbef_kommun.csv finns laddad)
        this.renderSniAndKrugman(mainKod, mainName, refCodes, refLabel);
    },

    getSniMapForRegionYear(kod, yr, branches) {
        const m = new Map();
        for (const b of branches) m.set(b, 0);
        for (const b of branches) {
            const v = AppData.sniByRegYearBransch.get(`${kod}|${yr}|${b}`) || 0;
            m.set(b, v);
        }
        return m;
    },

    computeKrugman(kod, yr, branches) {
        const mMap = this.getSniMapForRegionYear(kod, yr, branches);
        const rMap = this.getSniMapForRegionYear("0000", yr, branches);
        const mTot = Array.from(mMap.values()).reduce((a, b) => a + b, 0);
        const rTot = Array.from(rMap.values()).reduce((a, b) => a + b, 0);
        if (!mTot || !rTot) return null;

        let sumAbsDiff = 0;
        for (const b of branches) {
            const sM = (mMap.get(b) || 0) / mTot;
            const sR = (rMap.get(b) || 0) / rTot;
            sumAbsDiff += Math.abs(sM - sR);
        }
        return +(0.5 * sumAbsDiff).toFixed(3);
    },

    renderSniAndKrugman(mainKod, mainName, refCodes, refLabel) {
        const sniCard = document.getElementById("sniLqChartCanvas")?.closest(".chart-card");
        const krugCard = document.getElementById("krugmanChartCanvas")?.closest(".chart-card");
        const sniTableCard = document.getElementById("sniTableBody")?.closest(".table-card");

        if (!AppData.sniDagbef.length || !AppData.sniYears.length) {
            if (sniCard) sniCard.style.display = "none";
            if (krugCard) krugCard.style.display = "none";
            if (sniTableCard) sniTableCard.style.display = "none";
            document.getElementById("profileFootnote").innerHTML =
                `<em>Tips: Kör <code>steg5_sni_krugman.py</code> och lägg <code>data_sni_dagbef_kommun.csv</code> i <code>data/</code> för att även visa SNI-bransch-LQ och Krugmanindex.</em>`;
            return;
        }

        if (sniCard) sniCard.style.display = "flex";
        if (krugCard) krugCard.style.display = "flex";
        if (sniTableCard) sniTableCard.style.display = "block";

        const latestYr = AppData.sniYears[AppData.sniYears.length - 1];
        const baseYr = AppData.sniYears.includes("2020") ? "2020" : AppData.sniYears[0];
        document.getElementById("badgeSniYear").textContent = `SCB SNI ${latestYr}`;

        const branches = Array.from(new Set(AppData.sniDagbef.map(r => r.sni_bransch).filter(Boolean)));
        const mainSni = this.getSniMapForRegionYear(mainKod, latestYr, branches);
        const mainTot = Array.from(mainSni.values()).reduce((a, b) => a + b, 0);

        const refSni = new Map();
        for (const b of branches) refSni.set(b, 0);
        for (const rc of refCodes) {
            const m = this.getSniMapForRegionYear(rc, latestYr, branches);
            for (const [b, v] of m.entries()) refSni.set(b, (refSni.get(b) || 0) + v);
        }
        const refTot = Array.from(refSni.values()).reduce((a, b) => a + b, 0);

        const sniRows = branches.map(b => {
            const vol = mainSni.get(b) || 0;
            const refVol = refSni.get(b) || 0;
            const shareMain = mainTot > 0 ? (vol / mainTot) * 100 : 0;
            const shareRef = refTot > 0 ? (refVol / refTot) * 100 : 0;
            const lq = shareRef > 0 ? (shareMain / shareRef) : 0;
            return { bransch: b, vol, shareMain, shareRef, lq };
        }).sort((a, b) => b.lq - a.lq);

        this.lastSniRows = sniRows;

        const sniAsc = [...sniRows].sort((a, b) => a.lq - b.lq);
        document.getElementById("titleSniLQ").textContent =
            `Specialiseringskvoter per bransch (SNI, ${latestYr}) — ${mainName} vs. ${refLabel}`;
        document.getElementById("subSniLQ").textContent =
            `Underlag: Sysselsatta i dagbefolkningen (SCB SNI ${latestYr}) • Branschens andel delat med ${refLabel}`;

        if (this.sniLqChart) this.sniLqChart.destroy();
        this.sniLqChart = new Chart(document.getElementById("sniLqChartCanvas"), {
            type: "bar",
            data: {
                labels: sniAsc.map(r => r.bransch),
                datasets: [{
                    label: `SNI LQ (${latestYr})`,
                    data: sniAsc.map(r => +r.lq.toFixed(2)),
                    backgroundColor: sniAsc.map(r => r.lq >= 1.0 ? THEME.yellow500 : "rgba(92, 111, 123, 0.35)"),
                    borderColor: sniAsc.map(r => r.lq >= 1.0 ? THEME.teal900 : "rgba(92, 111, 123, 0.55)"),
                    borderWidth: sniAsc.map(r => r.lq >= 1.0 ? 1.4 : 1),
                    borderRadius: 3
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

        document.getElementById("titleSniTable").textContent =
            `Branschstruktur & specialiseringskvoter (SNI ${latestYr}) — ${mainName}`;
        document.getElementById("subSniTable").textContent =
            `Sysselsatta i dagbefolkningen (SCB SNI ${latestYr}) • Jämfört mot ${refLabel}`;
        document.getElementById("sniTableBody").innerHTML = sniRows.map(r => `
            <tr>
                <td><strong>${r.bransch}</strong></td>
                <td class="num">${Math.round(r.vol).toLocaleString("sv-SE")}</td>
                <td class="num">${r.shareMain.toFixed(1).replace(".", ",")} %</td>
                <td class="num">${r.shareRef.toFixed(1).replace(".", ",")} %</td>
                <td class="num ${r.lq >= 1.05 ? "trend-up" : ""}"><strong>${r.lq.toFixed(2).replace(".", ",")}</strong></td>
            </tr>
        `).join("");

        // Krugmanindex för Topp 12 kommuner (2020 vs senaste år)
        const krugMode = document.getElementById("selKrugmanYears")?.value || "COMPARE_YEARS";
        const top12Codes = ["0180", "1281", "0380", "1280", "0580", "1480", "1880", "1283", "2480", "0581", "0680", "1980"]
            .filter(c => AppData.regions.has(c));

        const kItems = top12Codes.map(c => {
            const kLat = this.computeKrugman(c, latestYr, branches);
            const kBase = (krugMode === "COMPARE_YEARS" && baseYr !== latestYr) ? this.computeKrugman(c, baseYr, branches) : null;
            return { kod: c, namn: App.getRegionName(c), kLat, kBase };
        }).sort((a, b) => (b.kLat || 0) - (a.kLat || 0));

        this.lastKrugmanItems = kItems;
        document.getElementById("titleKrugman").textContent = krugMode === "COMPARE_YEARS" && baseYr !== latestYr
            ? `Arbetsmarknadens specialiseringsgrad (Krugmanindex) — ${baseYr} vs. ${latestYr}`
            : `Arbetsmarknadens specialiseringsgrad (Krugmanindex) — ${latestYr}`;
        document.getElementById("subKrugman").textContent =
            `Sammantagen branschavvikelse från riket (dagbefolkning, SCB SNI) • ${mainName} markerad med gult`;

        const kDatasets = [];
        if (krugMode === "COMPARE_YEARS" && baseYr !== latestYr) {
            kDatasets.push({
                label: `${baseYr}`,
                data: kItems.map(x => x.kBase),
                backgroundColor: "rgba(92, 111, 123, 0.45)",
                borderRadius: 3
            });
        }
        kDatasets.push({
            label: `${latestYr}`,
            data: kItems.map(x => x.kLat),
            backgroundColor: kItems.map(x => x.kod === mainKod ? THEME.yellow500 : THEME.teal700),
            borderColor: kItems.map(x => x.kod === mainKod ? THEME.teal900 : "transparent"),
            borderWidth: kItems.map(x => x.kod === mainKod ? 1.8 : 0),
            borderRadius: 3
        });

        if (this.krugmanChart) this.krugmanChart.destroy();
        this.krugmanChart = new Chart(document.getElementById("krugmanChartCanvas"), {
            type: "bar",
            data: { labels: kItems.map(x => x.namn), datasets: kDatasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { position: "top", labels: { boxWidth: 12 } } },
                scales: {
                    x: { grid: { display: false }, ticks: { maxRotation: 35, font: { size: 11 } } },
                    y: { beginAtZero: true, grid: { color: "#ebf1f2" } }
                }
            }
        });

        const curKrug = kItems.find(x => x.kod === mainKod);
        document.getElementById("profileFootnote").innerHTML = curKrug && curKrug.kLat !== null
            ? `<strong>Krugmanindex för ${mainName} (${latestYr}):</strong> ${curKrug.kLat.toFixed(3).replace(".", ",")} mot riket` +
              (curKrug.kBase !== null ? ` (${baseYr}: ${curKrug.kBase.toFixed(3).replace(".", ",")}).` : ".")
            : "";
    },

    exportRadarMunPNG() {
        if (!this.lastRadarMunOpt) return;
        ExportUtils.exportEChartsPNG({
            echartsOption: this.lastRadarMunOpt,
            title: document.getElementById("titleRadarMunicipality").textContent,
            subtitle: document.getElementById("subRadarMunicipality").textContent,
            filename: `spindel_kommunprofil_${App.getRegionName(App.state.kommun)}`
        });
    },

    exportRadarReversePNG() {
        if (!this.lastRadarRevOpt) return;
        const revField = document.getElementById("selReverseField").value || "Område";
        ExportUtils.exportEChartsPNG({
            echartsOption: this.lastRadarRevOpt,
            title: document.getElementById("titleRadarReverse").textContent,
            subtitle: document.getElementById("subRadarReverse").textContent,
            filename: `spindel_omvand_profil_${revField}`
        });
    },

    exportLQPNG() {
        if (!this.lastLqRows.length) return;
        const refLabel = document.getElementById("selRefGroup").selectedOptions[0]?.textContent || "Referens";
        const mainName = App.getRegionName(App.state.kommun);
        const basisShort = this.getBasisShort(document.getElementById("selProfileBasis").value);
        const sortedAsc = [...this.lastLqRows].sort((a, b) => a.lq - b.lq || a.omr.localeCompare(b.omr, "sv"));

        ExportUtils.exportChartJSPNG({
            chartConfigBuilder: () => ({
                type: "bar",
                data: {
                    labels: sortedAsc.map(r => r.omr),
                    datasets: [{
                        label: "LQ",
                        data: sortedAsc.map(r => +r.lq.toFixed(2)),
                        backgroundColor: sortedAsc.map(r => r.lq >= 1.0 ? THEME.yellow500 : THEME.compareGray),
                        borderColor: sortedAsc.map(r => r.lq >= 1.0 ? THEME.teal900 : "transparent"),
                        borderWidth: sortedAsc.map(r => r.lq >= 1.0 ? 1.5 : 0)
                    }]
                },
                options: {
                    indexAxis: "y",
                    plugins: { legend: { display: false } },
                    scales: { x: { beginAtZero: true }, y: { ticks: { autoSkip: false } } }
                }
            }),
            title: `Specialiseringsindex (LQ) — ${mainName} vs. ${refLabel}`,
            subtitle: `Underlag: ${basisShort} • LQ > 1,0 = högre relativ koncentration`,
            filename: `lq_specialisering_${mainName}`
        });
    },

    exportSniLQPNG() {
        if (!this.lastSniRows.length) return;
        const sniAsc = [...this.lastSniRows].sort((a, b) => a.lq - b.lq);
        ExportUtils.exportChartJSPNG({
            chartConfigBuilder: () => ({
                type: "bar",
                data: {
                    labels: sniAsc.map(r => r.bransch),
                    datasets: [{ label: "SNI LQ", data: sniAsc.map(r => +r.lq.toFixed(2)), backgroundColor: THEME.teal700 }]
                },
                options: { indexAxis: "y", plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true }, y: { ticks: { autoSkip: false } } } }
            }),
            title: document.getElementById("titleSniLQ").textContent,
            subtitle: document.getElementById("subSniLQ").textContent,
            filename: `sni_lq_${App.getRegionName(App.state.kommun)}`
        });
    },

    exportKrugmanPNG() {
        if (!this.lastKrugmanItems.length) return;
        const mainKod = App.state.kommun;
        const latestYr = AppData.sniYears[AppData.sniYears.length - 1];
        const baseYr = AppData.sniYears.includes("2020") ? "2020" : AppData.sniYears[0];
        const krugMode = document.getElementById("selKrugmanYears")?.value || "COMPARE_YEARS";
        const ds = [];
        if (krugMode === "COMPARE_YEARS" && baseYr !== latestYr) {
            ds.push({ label: baseYr, data: this.lastKrugmanItems.map(x => x.kBase), backgroundColor: "rgba(92, 111, 123, 0.45)" });
        }
        ds.push({
            label: latestYr,
            data: this.lastKrugmanItems.map(x => x.kLat),
            backgroundColor: this.lastKrugmanItems.map(x => x.kod === mainKod ? THEME.yellow500 : THEME.teal700)
        });
        ExportUtils.exportChartJSPNG({
            chartConfigBuilder: () => ({
                type: "bar",
                data: { labels: this.lastKrugmanItems.map(x => x.namn), datasets: ds },
                options: { scales: { y: { beginAtZero: true } } }
            }),
            title: document.getElementById("titleKrugman").textContent,
            subtitle: document.getElementById("subKrugman").textContent,
            filename: `krugmanindex_${App.getRegionName(mainKod)}`
        });
    },

    exportProfileCSV() {
        const mainName = App.getRegionName(App.state.kommun);
        const refLabel = document.getElementById("selRefGroup").selectedOptions[0]?.textContent || "Referens";
        const basisShort = this.getBasisShort(document.getElementById("selProfileBasis").value);
        const headers = ["Kommun", "Referensgrupp", "Underlag", "Yrkesomrade", "Volym", "Andel_kommun_pct", "Andel_referens_pct", "LQ"];
        const rows = this.lastLqRows.map(r => [
            mainName, refLabel, basisShort, r.omr, Math.round(r.vol), r.shareMain.toFixed(2), r.shareRef.toFixed(2), r.lq.toFixed(2)
        ]);
        ExportUtils.downloadCSV(headers, rows, `arbetsmarknadsprofil_lq_${mainName}.csv`);
    },

    exportSniCSV() {
        const mainName = App.getRegionName(App.state.kommun);
        const refLabel = document.getElementById("selRefGroup").selectedOptions[0]?.textContent || "Referens";
        const headers = ["Kommun", "Referensgrupp", "Bransch_SNI", "Sysselsatta_dagbef", "Andel_kommun_pct", "Andel_referens_pct", "LQ"];
        const rows = this.lastSniRows.map(r => [
            mainName, refLabel, r.bransch, Math.round(r.vol), r.shareMain.toFixed(2), r.shareRef.toFixed(2), r.lq.toFixed(2)
        ]);
        ExportUtils.downloadCSV(headers, rows, `sni_bransch_lq_${mainName}.csv`);
    }
};

window.Tab2 = Tab2;
