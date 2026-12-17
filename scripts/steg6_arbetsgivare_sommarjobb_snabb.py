import os
import re
import time
import zipfile
from collections import defaultdict

import pandas as pd
import requests

# --- INSTÄLLNINGAR ---
START_DATE = "2020-01-01"
END_DATE = "2026-09-30"

R12_START = "2025-10"
R12_END = "2026-09"
R12_LABEL = "R12_2025_10_2026_09"

KOMMUNER = {
    "0580": "Linköping",
    "0581": "Norrköping",
    "0583": "Motala",
    "0584": "Mjölby",
    "0562": "Finspång",
    "0582": "Söderköping",
    "0561": "Åtvidaberg",
    "0513": "Kinda",
    "0563": "Vadstena",
    "0560": "Boxholm",
    "0586": "Valdemarsvik",
    "0509": "Ödeshög",
    "0512": "Ydre",
}

API_URL = "https://historical.api.jobtechdev.se/search"
HEADERS = {"User-Agent": "LinkopingAnalys-ArbetsgivareSommarjobb/1.1"}

SOMMAR_REGEX = re.compile(
    r"\b(sommarjobb|sommarvikari\w*|sommarpersonal|sommaranst\w*|sommar\s+vik\w*|feriearbet\w*|feriejobb|säsongsarbet\w*)\b",
    re.IGNORECASE,
)


def klassificera_sommarjobb(hit: dict) -> str:
    emp_type = str((hit.get("employment_type") or {}).get("label") or "").lower()
    duration = str((hit.get("duration") or {}).get("label") or "").lower()
    headline = str(hit.get("headline") or "")

    if any(k in emp_type for k in ("sommar", "ferie", "säsong")):
        return "Ja"
    if any(k in duration for k in ("sommar", "ferie")):
        return "Ja"
    if SOMMAR_REGEX.search(headline):
        return "Ja"
    return "Nej"


def klassificera_sektor(emp_name: str, org_nr: str):
    nl = (emp_name or "").lower()
    if any(w in nl for w in ("kommun", "stad")):
        return "Offentlig", "Kommun"
    if "region " in nl or nl.startswith("region"):
        return "Offentlig", "Region"
    if any(w in nl for w in (
        "universitet", "högskola", "skolverket", "polismyndigheten",
        "försvarsmakten", "arbetsförmedlingen", "försäkringskassan",
        "skatteverket", "trafikverket", "domstolsverket", "kriminalvården",
    )):
        return "Offentlig", "Stat"
    return "Privat", "Privat – Namnklassad"


def hamta_annonser_for_kommun(kommun_kod: str, kommun_namn: str):
    print(f"\nHämtar {kommun_namn} ({kommun_kod}) för {START_DATE} – {END_DATE}...", flush=True)
    agg = defaultdict(lambda: {"antal_annonser": 0, "lediga_jobb": 0})
    limit = 100
    max_offset = 2000

    months = pd.date_range(START_DATE, END_DATE, freq="MS")
    for idx_m, ms in enumerate(months, 1):
        me = ms + pd.offsets.MonthEnd(1)
        ym = ms.strftime("%Y-%m")
        ar_str = ms.strftime("%Y")
        p_after = ms.strftime("%Y-%m-%dT00:00:00")
        p_before = me.strftime("%Y-%m-%dT23:59:59")

        period_keys = [ar_str]
        if R12_START <= ym <= R12_END:
            period_keys.append(R12_LABEL)

        offset = 0
        month_ads = 0
        while offset < max_offset:
            params = {
                "municipality": kommun_kod,
                "published-after": p_after,
                "published-before": p_before,
                "limit": limit,
                "offset": offset,
            }
            data = {"hits": []}
            for attempt in range(3):
                try:
                    r = requests.get(API_URL, params=params, headers=HEADERS, timeout=25)
                    if r.status_code == 429:
                        time.sleep(2.0 * (attempt + 1))
                        continue
                    r.raise_for_status()
                    data = r.json()
                    break
                except Exception:
                    time.sleep(1.0 * (attempt + 1))

            hits = data.get("hits") or []
            if not hits:
                break

            month_ads += len(hits)
            for h in hits:
                emp = h.get("employer") or {}
                emp_name = str(emp.get("name") or "Ej angiven arbetsgivare").strip()
                org_nr = str(emp.get("organization_number") or "").strip()
                occ_field = str((h.get("occupation_field") or {}).get("label") or "Okänt / ej yrkesbestämt").strip()
                vac = h.get("number_of_vacancies")
                vac_int = int(vac) if isinstance(vac, (int, float)) and vac > 0 else 1

                ar_sommar = klassificera_sommarjobb(h)
                sektor, sektor_detalj = klassificera_sektor(emp_name, org_nr)

                for period_lbl in period_keys:
                    for omr_key in (occ_field, "Totalt"):
                        key = (
                            period_lbl, kommun_kod, kommun_namn, omr_key,
                            emp_name, org_nr, sektor, sektor_detalj, ar_sommar
                        )
                        agg[key]["antal_annonser"] += 1
                        agg[key]["lediga_jobb"] += vac_int

            if len(hits) < limit:
                break
            offset += limit
            time.sleep(0.01)

        print(f"  [{idx_m:2d}/{len(months)}] {kommun_namn} {ym}: {month_ads} annonser", flush=True)

    return agg


def main():
    t0 = time.time()
    all_rows = []
    for k_kod, k_namn in KOMMUNER.items():
        agg = hamta_annonser_for_kommun(k_kod, k_namn)
        for key, vals in agg.items():
            period_lbl, kommun_kod, kommun_namn, yrkesomrade, arbetsgivare, org_nr, sektor, sektor_detalj, ar_sommar = key
            all_rows.append({
                "period": period_lbl,
                "kommun_kod": kommun_kod,
                "kommun_namn": kommun_namn,
                "yrkesomrade": yrkesomrade,
                "arbetsgivare": arbetsgivare,
                "org_nr": org_nr,
                "sektor": sektor,
                "sektor_detalj": sektor_detalj,
                "ar_sommarjobb": ar_sommar,
                "antal_annonser": vals["antal_annonser"],
                "lediga_jobb": vals["lediga_jobb"],
            })

    df = pd.DataFrame(all_rows)
    if df.empty:
        print("⚠️ Inga rader hämtades.")
        return

    out_csv = "data_arbetsgivare.csv"
    df.sort_values(
        ["period", "kommun_kod", "yrkesomrade", "lediga_jobb"],
        ascending=[True, True, True, False],
    ).to_csv(out_csv, sep=";", index=False, encoding="utf-8-sig")

    size_mb = os.path.getsize(out_csv) / (1024 * 1024)
    print(f"\n✔ Sparade '{out_csv}' ({len(df):,} rader, {size_mb:.2f} MB) på {round((time.time() - t0)/60, 1)} min.", flush=True)

    lk_r12 = df[(df["kommun_kod"] == "0580") & (df["period"] == R12_LABEL) & (df["yrkesomrade"] == "Totalt")]
    print(f"\nKvalitetskontroll Linköping ({R12_LABEL}, Totalt):")
    print(lk_r12.groupby("ar_sommarjobb")[["antal_annonser", "lediga_jobb"]].sum())

    zip_name = "steg6_arbetsgivare_sommarjobb.zip"
    with zipfile.ZipFile(zip_name, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(out_csv)
    print(f"\n✔ Packade '{zip_name}'.", flush=True)
    try:
        from google.colab import files
        files.download(zip_name)
    except Exception:
        pass


if __name__ == "__main__":
    main()
