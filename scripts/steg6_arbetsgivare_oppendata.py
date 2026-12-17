import os
import re
import json
import time
import zipfile
from collections import defaultdict

import pandas as pd
import requests

# ==============================================================================
# HELAUTOMATISK FILBASERAD EXTRAKTION FRÅN AF/JOBTECH ÖPPEN DATA (2020–2026 + R12)
# - Laddar ner färdiga årsfiler (.jsonl.zip) direkt från data.jobtechdev.se i Colab
# - Strömmar en årsfil i taget, filtrerar direkt på dina kommuner och tar bort
#   tempfilen efteråt så att du slipper ladda ner eller spara gigantiska filer manuellt.
# - Klassificerar ar_sommarjobb ("Ja" / "Nej") via employment_type, duration & headline.
# - Exporterar data_arbetsgivare.csv i exakt samma format som dashboardens Flik 5.
# ==============================================================================

YEARS = [2020, 2021, 2022, 2023, 2024, 2025, 2026]

R12_START = "2025-10"
R12_END = "2026-09"
R12_LABEL = "R12_2025_10_2026_09"

OUTPUT_CSV = "data_arbetsgivare.csv"
DELETE_TEMP_ZIP = True  # Spara diskutrymme i Colab genom att radera årszippen när den lästs

# Standard-URL:er för JobTech Historical Ads (enriched jsonl zip)
BASE_URL = "https://data.jobtechdev.se/annonser/historiska"
URL_TEMPLATES = [
    "{base}/{year}.jsonl.zip",
    "{base}/{year}.enriched.jsonl.zip",
    "{base}/historical_ads_{year}.jsonl.zip",
]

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

HEADERS = {"User-Agent": "LinkopingAnalys-ArbetsgivareSommarjobb/2.0"}

SOMMAR_REGEX = re.compile(
    r"\b(sommarjobb|sommarvikari\w*|sommarpersonal|sommaranst\w*|sommar\s+vik\w*|feriearbet\w*|feriejobb|säsongsarbet\w*)\b",
    re.IGNORECASE,
)


def norm_kod(raw) -> str:
    s = str(raw or "").strip()
    if not s:
        return ""
    if s.isdigit() and len(s) == 3:
        return "0" + s
    return s


def norm_yrkesomrade(raw) -> str:
    s = str(raw or "").strip()
    if not s:
        return "Okänt / ej yrkesbestämt"
    sl = s.lower().replace("  ", " ")
    if sl in ("kropp och skönhetsvård", "kropp- och skönhetsvård", "kropps- och skönhetsvård", "kroppsvård"):
        return "Kropps- och skönhetsvård"
    return s


def klassificera_sommarjobb(emp_type: str, duration: str, headline: str) -> str:
    et = (emp_type or "").lower()
    du = (duration or "").lower()
    if any(k in et for k in ("sommar", "ferie", "säsong")):
        return "Ja"
    if any(k in du for k in ("sommar", "ferie")):
        return "Ja"
    if SOMMAR_REGEX.search(headline or ""):
        return "Ja"
    return "Nej"


def klassificera_sektor(emp_name: str):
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


def extrahera_fran_json_obj(obj: dict, agg: dict) -> bool:
    wp = obj.get("workplace_address") or {}
    kod = norm_kod(wp.get("municipality_code") or obj.get("municipality_code") or "")
    if kod not in KOMMUNER:
        return False

    pub = str(obj.get("publication_date") or obj.get("published") or "")
    ym = pub[:7] if len(pub) >= 7 else ""
    ar_str = pub[:4] if len(pub) >= 4 else ""
    if not ar_str.isdigit() or ar_str < "2020":
        return False

    emp = obj.get("employer") or {}
    emp_name = str(emp.get("name") or obj.get("employer_name") or "Ej angiven arbetsgivare").strip()
    org_nr = str(emp.get("organization_number") or obj.get("organization_number") or "").strip()

    occ_field_obj = obj.get("occupation_field") or {}
    occ_field = norm_yrkesomrade(occ_field_obj.get("label") if isinstance(occ_field_obj, dict) else occ_field_obj)

    emp_type_obj = obj.get("employment_type") or {}
    emp_type = emp_type_obj.get("label", "") if isinstance(emp_type_obj, dict) else str(emp_type_obj)

    dur_obj = obj.get("duration") or {}
    duration = dur_obj.get("label", "") if isinstance(dur_obj, dict) else str(dur_obj)

    headline = str(obj.get("headline") or "")
    vac = obj.get("number_of_vacancies")
    vac_int = int(vac) if isinstance(vac, (int, float)) and vac > 0 else 1

    ar_sommar = klassificera_sommarjobb(emp_type, duration, headline)
    sektor, sektor_detalj = klassificera_sektor(emp_name)
    kommun_namn = KOMMUNER[kod]

    period_keys = [ar_str]
    if R12_START <= ym <= R12_END:
        period_keys.append(R12_LABEL)

    for period_lbl in period_keys:
        for omr_key in (occ_field, "Totalt"):
            key = (period_lbl, kod, kommun_namn, omr_key, emp_name, org_nr, sektor, sektor_detalj, ar_sommar)
            agg[key]["antal_annonser"] += 1
            agg[key]["lediga_jobb"] += vac_int
    return True


def ladda_ner_arsfil(year: int) -> str:
    local_zip = f"tmp_ads_{year}.zip"
    if os.path.exists(local_zip) and os.path.getsize(local_zip) > 100000:
        print(f"  Använder redan nedladdad {local_zip}", flush=True)
        return local_zip

    for tmpl in URL_TEMPLATES:
        url = tmpl.format(base=BASE_URL, year=year)
        print(f"  Försöker ladda ner: {url} ...", flush=True)
        try:
            with requests.get(url, headers=HEADERS, stream=True, timeout=60) as r:
                if r.status_code != 200:
                    continue
                total_mb = int(r.headers.get("content-length", 0)) / (1024 * 1024)
                dl = 0
                with open(local_zip, "wb") as f:
                    for chunk in r.iter_content(chunk_size=1024 * 1024):
                        if not chunk:
                            continue
                        f.write(chunk)
                        dl += len(chunk)
                print(f"  ✔ Nedladdad {year}: {dl / (1024 * 1024):.1f} MB (totalt {total_mb:.1f} MB)", flush=True)
                return local_zip
        except Exception as e:
            print(f"  ⚠ Misslyckades för {url}: {e}", flush=True)
            if os.path.exists(local_zip):
                os.remove(local_zip)
    return ""


def bearbeta_zip(zip_path: str, year: int, agg: dict):
    t0 = time.time()
    n_tot = 0
    n_hit = 0
    with zipfile.ZipFile(zip_path, "r") as zf:
        members = [m for m in zf.namelist() if m.lower().endswith((".jsonl", ".json"))]
        for member in members:
            print(f"  Läser {member} ...", flush=True)
            with zf.open(member) as f:
                if member.lower().endswith(".jsonl"):
                    for line in f:
                        n_tot += 1
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            obj = json.loads(line.decode("utf-8", errors="ignore"))
                        except Exception:
                            continue
                        if extrahera_fran_json_obj(obj, agg):
                            n_hit += 1
                        if n_tot % 200000 == 0:
                            print(f"    [{year}] {n_tot:,} rader lästa -> {n_hit:,} träffar ({time.time() - t0:.1f}s)", flush=True)
                else:
                    data = json.load(f)
                    items = data if isinstance(data, list) else data.get("hits", [])
                    for obj in items:
                        n_tot += 1
                        if extrahera_fran_json_obj(obj, agg):
                            n_hit += 1
    print(f"✔ Klar med {year}: {n_tot:,} annonser lästa -> {n_hit:,} i dina kommuner ({time.time() - t0:.1f}s).", flush=True)


def main():
    t0 = time.time()
    agg = defaultdict(lambda: {"antal_annonser": 0, "lediga_jobb": 0})

    for year in YEARS:
        print(f"\n=== ÅR {year} ===", flush=True)
        zpath = ladda_ner_arsfil(year)
        if not zpath:
            print(f"⚠ Hittade ingen nedladdningsbar fil för {year} på {BASE_URL}. Hoppar över.", flush=True)
            continue
        bearbeta_zip(zpath, year, agg)
        if DELETE_TEMP_ZIP and os.path.exists(zpath):
            os.remove(zpath)
            print(f"  Raderade tempfil {zpath} för att spara utrymme.", flush=True)

    if not agg:
        print("\n⚠️ Inga annonser hämtades. Kontrollera URL-mönstret i BASE_URL/URL_TEMPLATES mot data.jobtechdev.se.")
        return

    rows = []
    for key, vals in agg.items():
        period_lbl, kod, kommun_namn, omr_key, emp_name, org_nr, sektor, sektor_detalj, ar_sommar = key
        rows.append({
            "period": period_lbl,
            "kommun_kod": kod,
            "kommun_namn": kommun_namn,
            "yrkesomrade": omr_key,
            "arbetsgivare": emp_name,
            "org_nr": org_nr,
            "sektor": sektor,
            "sektor_detalj": sektor_detalj,
            "ar_sommarjobb": ar_sommar,
            "antal_annonser": vals["antal_annonser"],
            "lediga_jobb": vals["lediga_jobb"],
        })

    out_df = pd.DataFrame(rows)
    out_df.sort_values(
        ["period", "kommun_kod", "yrkesomrade", "lediga_jobb"],
        ascending=[True, True, True, False],
    ).to_csv(OUTPUT_CSV, sep=";", index=False, encoding="utf-8-sig")

    size_mb = os.path.getsize(OUTPUT_CSV) / (1024 * 1024)
    print(f"\n✔ Sparade '{OUTPUT_CSV}' ({len(out_df):,} rader, {size_mb:.2f} MB) på {round((time.time() - t0)/60, 2)} min.", flush=True)

    lk_r12 = out_df[(out_df["kommun_kod"] == "0580") & (out_df["period"] == R12_LABEL) & (out_df["yrkesomrade"] == "Totalt")]
    if not lk_r12.empty:
        print(f"\nKvalitetskontroll Linköping ({R12_LABEL}, Totalt):")
        print(lk_r12.groupby("ar_sommarjobb")[["antal_annonser", "lediga_jobb"]].sum())

    zip_name = "steg6_arbetsgivare_sommarjobb_oppendata.zip"
    with zipfile.ZipFile(zip_name, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(OUTPUT_CSV)
    print(f"✔ Packade '{zip_name}'.", flush=True)
    try:
        from google.colab import files as colab_files
        colab_files.download(zip_name)
    except Exception:
        pass


if __name__ == "__main__":
    main()
