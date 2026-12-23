/* ==========================================================================
   EXPORT UTILS – Dokumentanpassad PNG-export (16:9 & 4:3) + CSV-nedladdning
   Renderar diagram i en fristående offscreen-yta med vit bakgrund, rubrik,
   filterundertitel och källfotnot – helt oberoende av skärmens bredd!
   ========================================================================== */

const ExportUtils = {
    getSelectedDimensions() {
        const sel = document.getElementById("selExportAspect");
        const mode = sel ? sel.value : "16:9";
        if (mode === "4:3") {
            return { width: 1000, height: 700, label: "4x3" };
        }
        return { width: 1280, height: 720, label: "16x9" };
    },

    /**
     * Ritar rubrik & undertitel utan att långa rubriker klipps i högerkant (särskilt i 4:3).
     * Skalar ned rubrikens teckenstorlek vid behov och radbryter om texten ändå är för bred.
     */
    drawHeader(ctx, title, subtitle, padX, maxW) {
        const cleanTitle = String(title || "").trim();
        ctx.fillStyle = THEME.teal900;

        let fontSize = 21;
        ctx.font = `bold ${fontSize}px 'Segoe UI', Arial, sans-serif`;
        while (fontSize > 16 && ctx.measureText(cleanTitle).width > maxW) {
            fontSize -= 1;
            ctx.font = `bold ${fontSize}px 'Segoe UI', Arial, sans-serif`;
        }

        let subtitleY = 64;
        if (ctx.measureText(cleanTitle).width <= maxW) {
            ctx.fillText(cleanTitle, padX, 38);
        } else {
            // Radbryt på mellanslag i upp till 2 rader
            const words = cleanTitle.split(/\s+/);
            let line1 = "";
            let idx = 0;
            while (idx < words.length) {
                const candidate = line1 ? `${line1} ${words[idx]}` : words[idx];
                if (ctx.measureText(candidate).width <= maxW || !line1) {
                    line1 = candidate;
                    idx++;
                } else {
                    break;
                }
            }
            const line2 = words.slice(idx).join(" ");
            ctx.font = "bold 16px 'Segoe UI', Arial, sans-serif";
            ctx.fillText(line1, padX, 30);
            if (line2) {
                ctx.fillText(line2, padX, 50);
            }
            subtitleY = 72;
        }

        if (subtitle) {
            ctx.fillStyle = "#52676c";
            ctx.font = "13.5px 'Segoe UI', Arial, sans-serif";
            ctx.fillText(subtitle, padX, subtitleY);
        }
    },

    /**
     * Exporterar valfritt Chart.js-diagram i fast upplösning (1280x720 eller 1000x700)
     * genom att klona konfigurationen till en offscreen-canvas och baka in rubrik + källa.
     */
    exportChartJSPNG({ chartConfigBuilder, title, subtitle, sourceText, filename }) {
        const dim = this.getSelectedDimensions();
        const padX = 44;
        const headerH = 92;
        const footerH = 44;
        const plotW = dim.width - padX * 2;
        const plotH = dim.height - headerH - footerH;

        // 1. Skapa dold behållare i fast pixelstorlek för Chart.js
        const hiddenWrap = document.createElement("div");
        hiddenWrap.style.position = "fixed";
        hiddenWrap.style.left = "-9999px";
        hiddenWrap.style.top = "0";
        hiddenWrap.style.width = `${plotW}px`;
        hiddenWrap.style.height = `${plotH}px`;

        const chartCanvas = document.createElement("canvas");
        chartCanvas.width = plotW;
        chartCanvas.height = plotH;
        hiddenWrap.appendChild(chartCanvas);
        document.body.appendChild(hiddenWrap);

        const cfg = chartConfigBuilder();
        cfg.options = cfg.options || {};
        cfg.options.animation = false;
        cfg.options.responsive = false;
        cfg.options.maintainAspectRatio = false;
        cfg.options.devicePixelRatio = 2; // Skarp text i Word & PowerPoint

        const tempChart = new Chart(chartCanvas, cfg);

        // 2. Komponera slutbild med vit bakgrund, Linköpings-linje, rubrik & källrad
        setTimeout(() => {
            const scale = 2;
            const outCanvas = document.createElement("canvas");
            outCanvas.width = dim.width * scale;
            outCanvas.height = dim.height * scale;
            const ctx = outCanvas.getContext("2d");
            ctx.scale(scale, scale);

            // Vit bakgrund
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, dim.width, dim.height);

            // Toppaccent i Linköpings teal + liten gul markör
            ctx.fillStyle = THEME.teal800;
            ctx.fillRect(0, 0, dim.width, 6);
            ctx.fillStyle = THEME.yellow500;
            ctx.fillRect(0, 0, 140, 6);

            // Rubrik & undertitel (skalas/radbryts automatiskt i t.ex. 4:3)
            this.drawHeader(ctx, title, subtitle, padX, plotW);

            // Rita in själva diagrammet
            ctx.drawImage(chartCanvas, padX, headerH, plotW, plotH);

            // Sidfot / källa
            ctx.strokeStyle = "#e1ebed";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(padX, dim.height - footerH + 6);
            ctx.lineTo(dim.width - padX, dim.height - footerH + 6);
            ctx.stroke();

            ctx.fillStyle = "#52676c";
            ctx.font = "12px 'Segoe UI', Arial, sans-serif";
            ctx.fillText(sourceText || "Källa: Arbetsförmedlingen, Historiska platsannonser (JobTech) & SCB • Bearbetning: Analys & Utredning, Linköpings kommun", padX, dim.height - 15);

            // Ladda ner PNG
            const link = document.createElement("a");
            const safeName = (filename || "diagram_linkoping").replace(/[^a-zA-Z0-9_-]/g, "_");
            link.download = `${safeName}_${dim.label}.png`;
            link.href = outCanvas.toDataURL("image/png", 1.0);
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);

            tempChart.destroy();
            document.body.removeChild(hiddenWrap);
        }, 60);
    },

    /**
     * Exporterar ECharts-instans (för Flik 2 & Flik 6 i Leverans 2–3) i samma fasta 16:9 / 4:3-format.
     */
    exportEChartsPNG({ echartsOption, title, subtitle, sourceText, filename }) {
        const dim = this.getSelectedDimensions();
        const padX = 44;
        const headerH = 92;
        const footerH = 44;
        const plotW = dim.width - padX * 2;
        const plotH = dim.height - headerH - footerH;

        const hiddenDiv = document.createElement("div");
        hiddenDiv.style.position = "fixed";
        hiddenDiv.style.left = "-9999px";
        hiddenDiv.style.width = `${plotW}px`;
        hiddenDiv.style.height = `${plotH}px`;
        document.body.appendChild(hiddenDiv);

        const ec = echarts.init(hiddenDiv, null, { renderer: "canvas", devicePixelRatio: 2 });
        const optCopy = JSON.parse(JSON.stringify(echartsOption));
        optCopy.animation = false;
        ec.setOption(optCopy);

        setTimeout(() => {
            const img = new Image();
            img.onload = () => {
                const scale = 2;
                const outCanvas = document.createElement("canvas");
                outCanvas.width = dim.width * scale;
                outCanvas.height = dim.height * scale;
                const ctx = outCanvas.getContext("2d");
                ctx.scale(scale, scale);

                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, dim.width, dim.height);
                ctx.fillStyle = THEME.teal800;
                ctx.fillRect(0, 0, dim.width, 6);
                ctx.fillStyle = THEME.yellow500;
                ctx.fillRect(0, 0, 140, 6);

                this.drawHeader(ctx, title, subtitle, padX, plotW);

                ctx.drawImage(img, padX, headerH, plotW, plotH);

                ctx.strokeStyle = "#e1ebed";
                ctx.beginPath();
                ctx.moveTo(padX, dim.height - footerH + 6);
                ctx.lineTo(dim.width - padX, dim.height - footerH + 6);
                ctx.stroke();

                ctx.fillStyle = "#52676c";
                ctx.font = "12px 'Segoe UI', Arial, sans-serif";
                ctx.fillText(sourceText || "Källa: Arbetsförmedlingen, Historiska platsannonser (JobTech) & SCB • Bearbetning: Analys & Utredning, Linköpings kommun", padX, dim.height - 15);

                const link = document.createElement("a");
                const safeName = (filename || "echarts_linkoping").replace(/[^a-zA-Z0-9_-]/g, "_");
                link.download = `${safeName}_${dim.label}.png`;
                link.href = outCanvas.toDataURL("image/png", 1.0);
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);

                ec.dispose();
                document.body.removeChild(hiddenDiv);
            };
            img.src = ec.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: "#ffffff" });
        }, 80);
    },

    downloadCSV(headers, rows, filename) {
        const escapeCell = v => {
            if (v === null || v === undefined) return "";
            const s = String(v);
            return s.includes(";") || s.includes('"') || s.includes("\n")
                ? `"${s.replace(/"/g, '""')}"`
                : s;
        };
        const lines = [
            headers.map(escapeCell).join(";"),
            ...rows.map(r => r.map(escapeCell).join(";"))
        ];
        // UTF-8 BOM (\uFEFF) gör att svenska å/ä/ö öppnas rätt direkt i Excel
        const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    },

    exportActiveTabCSV() {
        if (App.activeTab === "tab-oversikt" && window.Tab1) Tab1.exportChartCSV("both");
        else if (App.activeTab === "tab-profil" && window.Tab2) Tab2.exportProfileCSV();
        else if (App.activeTab === "tab-matchning" && window.Tab3) Tab3.exportMatchingCSV();
        else if (App.activeTab === "tab-yrken" && window.Tab4) Tab4.exportOccTableCSV();
    }
};
