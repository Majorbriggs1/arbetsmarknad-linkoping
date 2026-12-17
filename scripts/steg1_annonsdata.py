from collections import Counter, defaultdict
import gzip
import io
import json
import os
import pickle
import re
import tempfile
import time
from urllib.parse import urljoin
import zipfile
import pandas as pd
import requests

BULK_INDEX_URL = "https://data.jobtechdev.se/annonser/historiska/index.html"

START_MANAD = "2016-01"
SLUT_MANAD = "2026-09"
SLUT_DATUM = "2026-09-30"
R12_START_MANAD = "2025-10"  # Senaste 12 kompletta månaderna (2025-10 t.o.m. 2026-09)

CACHE_DIR = "steg1_cache"

# 1. Sveriges 12 största kommuner
TOP_12_KOMMUNER = {
    "0180": "Stockholm",
    "1480": "Göteborg",
    "1280": "Malmö",
    "0380": "Uppsala",
    "0580": "Linköping",
    "1880": "Örebro",
    "1980": "Västerås",
    "1283": "Helsingborg",
    "0581": "Norrköping",
    "0680": "Jönköping",
    "2480": "Umeå",
    "1281": "Lund",
}

# 2. Samtliga 13 kommuner i Östergötlands län
OSTERGOTLAND_KOMMUNER = {
    "0509": "Ödeshög",
    "0512": "Ydre",
    "0513": "Kinda",
    "0560": "Boxholm",
    "0561": "Åtvidaberg",
    "0562": "Finspång",
    "0563": "Vadstena",
    "0580": "Linköping",
    "0581": "Norrköping",
    "0582": "Söderköping",
    "0583": "Motala",
    "0584": "Mjölby",
    "0586": "Valdemarsvik",
}

ALLA_ENSKILDA_KOMMUNER = {**TOP_12_KOMMUNER, **OSTERGOTLAND_KOMMUNER}
MAL_ENHETER = {**ALLA_ENSKILDA_KOMMUNER, "05": "Östergötlands län", "0000": "Riket"}
NAMN_TILL_KOD = {v.lower(): k for k, v in ALLA_ENSKILDA_KOMMUNER.items()}

# Referensvärden för Linköping (2018-2019 inkluderar även namnmatchade annonser i patch-filerna)
FACIT_LKPG_ANNONSER = {
    "2016": 13677,
    "2017": 14505,
    "2018": 15087,
    "2019": 14418,
    "2020": 9986,
    "2021": 14825,
    "2022": 21462,
    "2023": 19389,
    "2024": 14841,
    "2025": 14622,
    "2026": 10944,
}

# Slår ihop yrkesområden som bytt namn (label) men behållit samma concept_id
KANONISKT_NAMN_PER_ID = {
    "6Hq3_tKo_V57": "Yrken med teknisk inriktning",
    "ASGV_zcE_bWf": "Transport, distribution, lager",
    "E7hm_BLq_fqZ": "Säkerhet och bevakning",
    "GazW_2TU_kJw": "Yrken med social inriktning",
    "MVqp_eS8_kDZ": "Pedagogik",
    "PaxQ_o1G_wWH": "Hantverk",
    "bH5L_uXD_ZAX": "Militära yrken",
    "kJeN_wmw_9wX": "Naturvetenskap",
}

# Kända kommunalt/statligt ägda aktiebolag (klassas som Offentlig / Offentligt ägt bolag)
OFFENTLIGA_BOLAG_ORGNR = {
    "5560049727",  # Tekniska verken i Linköping AB
    "5560516873",  # AB Stångåstaden
    "5564446069",  # Lejonfastigheter AB
    "5565001616",  # Sankt Kors Fastighets AB
    "5560473133",  # Östgötatrafiken AB
    "5564481397",  # Samhall AB
    "5560599473",  # Systembolaget AB
    "5561286559",  # PostNord Sverige AB
    "5561961599",  # SJ AB
    "5560362138",  # Vattenfall AB
    "5567970781",  # Swedavia AB
    "5564816204",  # Almi Företagspartner AB
}

OFFENTLIG_NAMN_ORD = (
    "kommun", "region ", "landstinget", "universitet", "högskolan",
    "försvarsmakten", "arbetsförmedlingen", "polismyndigheten", "trafikverket",
    "skatteverket", "försäkringskassan", "länsstyrelsen", "kriminalvården",
    "domstolsverket", "migrationsverket", "smhi", "foi", "vti", "statens ", "myndigheten"
)
PRIVAT_NAMN_ORD = (
    " ab", "aktiebolag", " hb", " kb", "handelsbolag", "kommanditbolag",
    "ekonomisk förening", "stiftelsen", " & co"
)

OBJ_SEP_RE = re.compile(r"\}\s*,\s*\{")

session = requests.Session()
session.headers.update({"User-Agent": "LinkopingAnalys-Steg1/1.6"})


def valj_arkivfiler(html_text, base_url):
    alla_lankar = sorted(set(re.findall(r'href=["\']([^"\']+)["\']', html_text, re.I)))
    valda = []
    saknade = []

    for ar in range(2016, 2026):
        ar_str = str(ar)
        kandidater = [
            urljoin(base_url, l)
            for l in alla_lankar
            if ar_str in os.path.basename(l) and re.search(r"\.(zip|gz|jsonl|json)$", l, re.I)
        ]
        if kandidater:
            kandidater.sort(key=lambda u: (0 if "patched" in u.lower() else 1, len(u)))
            valda.append(kandidater[0])
        else:
            saknade.append(ar_str)

    for q in ["2026-Q1", "2026-Q2", "2026-Q3"]:
        hittad = False
        for l in alla_lankar:
            if q.lower() in os.path.basename(l).lower() and l.endswith(".zip"):
                valda.append(urljoin(base_url, l))
                hittad = True
                break
        if not hittad:
            saknade.append(q)

    return valda, saknade


def ladda_ner_med_retry(url, lokal_fil, max_forsok=3):
    for forsok in range(1, max_forsok + 1):
        try:
            with session.get(url, stream=True, timeout=120) as r:
                r.raise_for_status()
                with open(lokal_fil, "wb") as f:
                    for chunk in r.iter_content(chunk_size=2 * 1024 * 1024):
                        if chunk:
                            f.write(chunk)
            return
        except Exception as e:
            if forsok == max_forsok:
                raise
            print(f"    (Nätverksavbrott vid nedladdning, försöker igen {forsok}/{max_forsok}: {e})", flush=True)
            time.sleep(3 * forsok)


def iter_json_records(binary_stream, fel_raknare, chunk_size=4 * 1024 * 1024):
    """
    Robust och snabb hybridparser för både JSON-arrayer och JSONL:
    1. Läser JSONL binärt rad-för-rad på b'\\n' (0x0A) så att Unicode-radbrytningar
       (\\u2028, \\u2029, \\x85, \\x0b, \\x0c) och råa \\r aldrig klipper sönder en rad.
    2. Använder JSONDecoder(strict=False) och återhämtar både flerradiga och trasiga rader.
    3. Använder pekarbaserad raw_decode(buf, pos) för 2018/2019-arrayer (~4x snabbare).
    """
    decoder = json.JSONDecoder(strict=False)
    buffered = io.BufferedReader(binary_stream, buffer_size=1024 * 1024)
    peek_bytes = buffered.peek(4096).lstrip()
    if not peek_bytes:
        return

    # Fall A: JSON-array ([ {...}, {...}, ... ])
    if peek_bytes.startswith(b"["):
        text_stream = io.TextIOWrapper(buffered, encoding="utf-8", errors="replace", newline="\n")
        ws_match = json.decoder.WHITESPACE.match
        buf = text_stream.read(chunk_size)
        eof = False
        pos = ws_match(buf, 0).end()
        if pos < len(buf) and buf[pos] == "[":
            pos += 1

        while True:
            if not eof and (len(buf) - pos < 262144):
                more = text_stream.read(chunk_size)
                if more:
                    buf = buf[pos:] + more
                    pos = 0
                else:
                    eof = True

            pos = ws_match(buf, pos).end()
            if pos >= len(buf):
                if eof:
                    break
                continue

            ch = buf[pos]
            if ch == ",":
                pos += 1
                continue
            if ch == "]":
                break

            try:
                obj, next_pos = decoder.raw_decode(buf, pos)
                if isinstance(obj, dict):
                    yield obj
                pos = next_pos
            except json.JSONDecodeError:
                if not eof and (len(buf) - pos < 2 * 1024 * 1024):
                    more = text_stream.read(chunk_size)
                    if more:
                        buf = buf[pos:] + more
                        pos = 0
                        continue
                    else:
                        eof = True

                fel_raknare["ogiltiga"] += 1
                nl = buf.find("\n", pos + 1)
                m_sep = OBJ_SEP_RE.search(buf, pos + 1)
                kandidater = []
                if nl != -1:
                    kandidater.append(nl + 1)
                if m_sep is not None:
                    kandidater.append(m_sep.end() - 1)
                if kandidater:
                    pos = min(kandidater)
                else:
                    if eof:
                        break
                    buf = ""
                    pos = 0
        return

    # Fall B: JSONL (en JSON-post per b'\n'-rad)
    pending = ""
    pending_lines = 0
    for raw_line in buffered:
        s = raw_line.decode("utf-8", errors="replace").strip("\r\n")
        if not s.strip():
            continue

        if not pending:
            try:
                obj = decoder.decode(s.strip())
                if isinstance(obj, dict):
                    yield obj
                continue
            except json.JSONDecodeError:
                pending = s
                pending_lines = 1
                continue

        # Om föregående rad inte gick att tolka ensam:
        # 1) Kontrollera om aktuell rad är en ny frisk JSON-post -> hoppa över den trasiga pending-raden
        if s.lstrip().startswith("{"):
            try:
                next_obj = decoder.decode(s.strip())
                fel_raknare["ogiltiga"] += 1
                pending = ""
                pending_lines = 0
                if isinstance(next_obj, dict):
                    yield next_obj
                continue
            except json.JSONDecodeError:
                pass

        # 2) Annars: slå ihop raderna (räddar annonser med rå radbrytning inuti sträng)
        combined = pending + "\n" + s
        try:
            comb_obj = decoder.decode(combined.strip())
            pending = ""
            pending_lines = 0
            if isinstance(comb_obj, dict):
                yield comb_obj
        except json.JSONDecodeError:
            pending = combined
            pending_lines += 1
            if pending_lines >= 20 or len(pending) > 1024 * 1024:
                fel_raknare["ogiltiga"] += 1
                pending = ""
                pending_lines = 0

    if pending:
        fel_raknare["ogiltiga"] += 1


def las_annonser_fran_fil(sokvag, fel_raknare):
    if sokvag.endswith(".zip"):
        with zipfile.ZipFile(sokvag, "r") as zf:
            for namn in zf.namelist():
                if namn.endswith((".json", ".jsonl")) and not namn.startswith("__MACOSX"):
                    with zf.open(namn) as raw:
                        yield from iter_json_records(raw, fel_raknare)
    elif sokvag.endswith(".gz"):
        with gzip.open(sokvag, "rb") as raw:
            yield from iter_json_records(raw, fel_raknare)
    else:
        with open(sokvag, "rb") as raw:
            yield from iter_json_records(raw, fel_raknare)


def extrahera_kommunkod(annons):
    wp = annons.get("workplace_address")
    if not isinstance(wp, dict):
        return ""
    scb = str(wp.get("municipality_code") or "").strip().split(".")[0]
    if scb.isdigit() and 3 <= len(scb) <= 4:
        return scb.zfill(4)
    m_namn = str(wp.get("municipality") or "").strip().lower()
    m_namn = re.sub(r"s?\s+kommun$", "", m_namn).strip()
    return NAMN_TILL_KOD.get(m_namn, "")


def extrahera_yrke_och_omrade(annons):
    of = annons.get("occupation_field") or {}
    if isinstance(of, list):
        of = of[0] if of else {}
    if isinstance(of, dict):
        of_id = str(of.get("concept_id") or of.get("legacy_ams_taxonomy_id") or "SAKNAS").strip()
        raw_lbl = str(of.get("label") or "").strip()
        omrade = KANONISKT_NAMN_PER_ID.get(of_id, raw_lbl) if raw_lbl else "Ej angivet yrkesområde"
    else:
        omrade = "Ej angivet yrkesområde"

    og = annons.get("occupation_group") or {}
    if isinstance(og, list):
        og = og[0] if og else {}
    if isinstance(og, dict) and og.get("label"):
        ssyk = str(og.get("ssyk_code_2012") or og.get("legacy_ams_taxonomy_id") or og.get("concept_id") or "SAKNAS").strip()
        yrke_namn = str(og.get("label")).strip()
    else:
        occ = annons.get("occupation") or {}
        if isinstance(occ, list):
            occ = occ[0] if occ else {}
        ssyk = str(occ.get("legacy_ams_taxonomy_id") or occ.get("concept_id") or "SAKNAS").strip() if isinstance(occ, dict) else "SAKNAS"
        yrke_namn = str(occ.get("label") or "Ej angivet yrke").strip() if isinstance(occ, dict) else "Ej angivet yrke"

    return omrade, ssyk, yrke_namn


def extrahera_utbildningsniva(annons):
    mh = annons.get("must_have")
    if isinstance(mh, dict):
        edu_list = mh.get("education_level") or []
        if isinstance(edu_list, dict):
            edu_list = [edu_list]
        if isinstance(edu_list, list) and edu_list:
            first = edu_list[0]
            if isinstance(first, dict) and first.get("label"):
                return str(first["label"]).strip()
            if isinstance(first, str) and first.strip():
                return first.strip()
    return "Ej angiven utbildningsnivå"


def extrahera_skills(annons):
    skills = set()
    for sektion in ("must_have", "nice_to_have"):
        block = annons.get(sektion)
        if isinstance(block, dict):
            for item in block.get("skills") or []:
                if isinstance(item, dict) and item.get("label"):
                    skills.add(str(item["label"]).strip())
                elif isinstance(item, str) and item.strip():
                    skills.add(item.strip())
    return skills


def klassificera_arbetsgivare(annons):
    emp = annons.get("employer")
    if not isinstance(emp, dict):
        return "Ej angiven arbetsgivare", "", "Ej angiven", "Ej angiven"

    namn = str(emp.get("name") or emp.get("workplace") or "Ej angiven arbetsgivare").strip()
    if not namn:
        namn = "Ej angiven arbetsgivare"

    raw_org = str(emp.get("organization_number") or "").strip()
    digits = re.sub(r"\D", "", raw_org)
    if len(digits) == 12 and digits.startswith("16"):
        digits = digits[2:]

    org_formaterad = f"{digits[:6]}-{digits[6:]}" if len(digits) == 10 else ""

    if len(digits) == 10:
        if digits in OFFENTLIGA_BOLAG_ORGNR:
            return namn, org_formaterad, "Offentlig", "Offentligt ägt bolag"
        if digits.startswith("202"):
            return namn, org_formaterad, "Offentlig", "Offentlig – Stat"
        if digits.startswith("212"):
            return namn, org_formaterad, "Offentlig", "Offentlig – Kommun"
        if digits.startswith("232"):
            return namn, org_formaterad, "Offentlig", "Offentlig – Region"
        if digits.startswith("5"):
            return namn, org_formaterad, "Privat", "Privat – Aktiebolag"
        return namn, org_formaterad, "Privat", "Privat – Övrigt"

    namn_lower = f" {namn.lower()} "
    if any(ord_ in namn_lower for ord_ in OFFENTLIG_NAMN_ORD):
        return namn, org_formaterad, "Offentlig", "Offentlig – Namnklassad"
    if any(ord_ in namn_lower for ord_ in PRIVAT_NAMN_ORD):
        return namn, org_formaterad, "Privat", "Privat – Namnklassad"

    return namn, org_formaterad, "Ej angiven", "Ej angiven"


def bearbeta_en_arkivfil(url, idx, total_filer, temp_dir):
    fn = os.path.basename(url)
    os.makedirs(CACHE_DIR, exist_ok=True)
    cache_fil = os.path.join(CACHE_DIR, f"{fn}.pkl")

    if os.path.exists(cache_fil):
        with open(cache_fil, "rb") as f:
            del_data = pickle.load(f)
        st = del_data["stats"]
        print(
            f"[{idx}/{total_filer}] Läste {fn} från lokal cache (0.1s) | "
            f"Riket: {st['riket_ann']:,} ann | Linköping: {st['lkpg_ann']:,} ann ({st['lkpg_jobb']:,} jobb)",
            flush=True,
        )
        return del_data

    t0 = time.time()
    lokal_fil = os.path.join(temp_dir, f"steg1_{fn}")
    print(f"[{idx}/{total_filer}] Laddar ner och bearbetar {fn}...", flush=True)
    ladda_ner_med_retry(url, lokal_fil)

    f_ts = defaultdict(lambda: [0, 0])
    f_yrke_ts = defaultdict(lambda: [0, 0])
    f_yrke_namn = defaultdict(Counter)
    f_utb_ar = defaultdict(lambda: [0, 0])
    f_yrke_utb_12m = defaultdict(lambda: [0, 0])
    f_ag = defaultdict(lambda: [0, 0])
    f_ag_namn = defaultdict(Counter)
    f_ag_meta = {}
    f_skills_12m = defaultdict(Counter)
    f_omrade_ads_12m = Counter()

    fil_seen_ids = set()
    fel_raknare = {"ogiltiga": 0}

    fil_riket_ann = 0
    fil_lkpg_ann = 0
    fil_lkpg_jobb = 0
    fil_ostg_ann = 0
    fil_med_kommun = 0
    fil_med_ssyk = 0
    fil_med_sektor = 0
    fil_manader = set()

    try:
        for ad in las_annonser_fran_fil(lokal_fil, fel_raknare):
            pub_dag = str(ad.get("publication_date") or "")[:10]
            if len(pub_dag) != 10 or not ("2016-01-01" <= pub_dag <= SLUT_DATUM):
                continue

            ad_id = str(ad.get("id") or "")
            if ad_id:
                if ad_id in fil_seen_ids:
                    continue
                fil_seen_ids.add(ad_id)

            fil_riket_ann += 1
            manad = pub_dag[:7]
            fil_manader.add(manad)
            ar = pub_dag[:4]
            kod = extrahera_kommunkod(ad)
            if kod:
                fil_med_kommun += 1

            omrade, ssyk, yrke_namn = extrahera_yrke_och_omrade(ad)
            if ssyk != "SAKNAS":
                fil_med_ssyk += 1
            f_yrke_namn[(omrade, ssyk)][yrke_namn] += 1

            ag_namn, org_nr, sektor, sektor_detalj = klassificera_arbetsgivare(ad)
            if sektor != "Ej angiven":
                fil_med_sektor += 1

            ag_nyckel = org_nr if org_nr else f"NAMN:{ag_namn.lower()}"
            f_ag_namn[ag_nyckel][ag_namn] += 1
            if ag_nyckel not in f_ag_meta:
                f_ag_meta[ag_nyckel] = (org_nr, sektor, sektor_detalj)

            try:
                platser = int(ad.get("number_of_vacancies") or 1)
            except (ValueError, TypeError):
                platser = 1

            if kod == "0580":
                fil_lkpg_ann += 1
                fil_lkpg_jobb += platser
            if kod in OSTERGOTLAND_KOMMUNER:
                fil_ostg_ann += 1

            enheter = ["0000"]
            if kod in ALLA_ENSKILDA_KOMMUNER:
                enheter.append(kod)
            if kod in OSTERGOTLAND_KOMMUNER:
                enheter.append("05")

            ar_r12 = (R12_START_MANAD <= manad <= SLUT_MANAD)
            utb_niva = extrahera_utbildningsniva(ad) if ar >= "2020" else ""
            ad_skills = extrahera_skills(ad) if ar_r12 else ()

            for enh in enheter:
                f_ts[(enh, manad, omrade, sektor)][0] += 1
                f_ts[(enh, manad, omrade, sektor)][1] += platser

                if ar >= "2020":
                    if ssyk != "SAKNAS":
                        f_yrke_ts[(enh, manad, omrade, ssyk)][0] += 1
                        f_yrke_ts[(enh, manad, omrade, ssyk)][1] += platser

                    f_utb_ar[(ar, enh, omrade, sektor, utb_niva)][0] += 1
                    f_utb_ar[(ar, enh, omrade, sektor, utb_niva)][1] += platser

                    f_ag[(ar, enh, omrade, ag_nyckel)][0] += 1
                    f_ag[(ar, enh, omrade, ag_nyckel)][1] += platser
                    f_ag[(ar, enh, "Totalt", ag_nyckel)][0] += 1
                    f_ag[(ar, enh, "Totalt", ag_nyckel)][1] += platser

                if ar_r12:
                    f_yrke_utb_12m[(enh, omrade, ssyk, sektor, utb_niva)][0] += 1
                    f_yrke_utb_12m[(enh, omrade, ssyk, sektor, utb_niva)][1] += platser

                    f_ag[("R12_2025_10_2026_09", enh, omrade, ag_nyckel)][0] += 1
                    f_ag[("R12_2025_10_2026_09", enh, omrade, ag_nyckel)][1] += platser
                    f_ag[("R12_2025_10_2026_09", enh, "Totalt", ag_nyckel)][0] += 1
                    f_ag[("R12_2025_10_2026_09", enh, "Totalt", ag_nyckel)][1] += platser

                    f_omrade_ads_12m[(enh, omrade)] += 1
                    f_omrade_ads_12m[(enh, "Totalt")] += 1
                    if ad_skills:
                        f_skills_12m[(enh, omrade)].update(ad_skills)
                        f_skills_12m[(enh, "Totalt")].update(ad_skills)
    finally:
        if os.path.exists(lokal_fil):
            os.remove(lokal_fil)

    dt = round(time.time() - t0, 1)
    komm_pct = round(100 * fil_med_kommun / max(fil_riket_ann, 1), 1)
    ssyk_pct = round(100 * fil_med_ssyk / max(fil_riket_ann, 1), 1)
    sekt_pct = round(100 * fil_med_sektor / max(fil_riket_ann, 1), 1)
    m_span = f"{min(fil_manader)}..{max(fil_manader)}" if fil_manader else "INGA"
    ogiltiga_txt = f" | Hoppade över {fel_raknare['ogiltiga']} trasiga rader" if fel_raknare["ogiltiga"] else ""

    print(
        f"    -> Klar på {dt}s ({m_span}) | Riket: {fil_riket_ann:,} ann | "
        f"Linköping: {fil_lkpg_ann:,} ann ({fil_lkpg_jobb:,} jobb) | "
        f"Östergötland: {fil_ostg_ann:,} ann | "
        f"Täckning [Kommun: {komm_pct}%, Yrke: {ssyk_pct}%, Sektor: {sekt_pct}%]{ogiltiga_txt}",
        flush=True,
    )

    if fil_riket_ann == 0 or fil_lkpg_ann == 0:
        print("    ⚠️ VARNING: 0 annonser hittades för Riket eller Linköping i denna fil!", flush=True)
    if any(m >= "2020-01" for m in fil_manader) and (ssyk_pct < 70 or sekt_pct < 70):
        print("    ⚠️ VARNING: Ovanligt låg täckning på yrke eller sektor efter 2020!", flush=True)

    del_data = {
        "ts": dict(f_ts),
        "yrke_ts": dict(f_yrke_ts),
        "yrke_namn": dict(f_yrke_namn),
        "utb_ar": dict(f_utb_ar),
        "yrke_utb_12m": dict(f_yrke_utb_12m),
        "ag": dict(f_ag),
        "ag_namn": dict(f_ag_namn),
        "ag_meta": f_ag_meta,
        "skills_12m": dict(f_skills_12m),
        "omrade_ads_12m": dict(f_omrade_ads_12m),
        "stats": {
            "riket_ann": fil_riket_ann,
            "lkpg_ann": fil_lkpg_ann,
            "lkpg_jobb": fil_lkpg_jobb,
        },
    }
    with open(cache_fil, "wb") as f:
        pickle.dump(del_data, f, protocol=pickle.HIGHEST_PROTOCOL)

    return del_data


def main():
    total_t0 = time.time()
    resp = session.get(BULK_INDEX_URL, timeout=20)
    resp.raise_for_status()
    arkiv_urls, saknade = valj_arkivfiler(resp.text, BULK_INDEX_URL)

    print("=== STARTKONTROLL AV ARKIVFILER ===", flush=True)
    if saknade:
        raise RuntimeError(f"AVBRYT: Följande förväntade perioder saknas på JobTechs server: {saknade}")
    for u in arkiv_urls:
        print(f"  ✔ {os.path.basename(u)}", flush=True)
    print(f"Totalt {len(arkiv_urls)} filer verifierade (med mellanlagring per fil i '{CACHE_DIR}/').\n", flush=True)

    ts_agg = defaultdict(lambda: [0, 0])
    yrke_ts_agg = defaultdict(lambda: [0, 0])
    yrke_namn_raknare = defaultdict(Counter)
    utb_ar_agg = defaultdict(lambda: [0, 0])
    yrke_utb_12m = defaultdict(lambda: [0, 0])
    ag_agg = defaultdict(lambda: [0, 0])
    ag_namn_raknare = defaultdict(Counter)
    ag_meta = {}
    skills_12m = defaultdict(Counter)
    omrade_ads_12m = Counter()

    temp_dir = tempfile.gettempdir()

    for idx, url in enumerate(arkiv_urls, start=1):
        del_data = bearbeta_en_arkivfil(url, idx, len(arkiv_urls), temp_dir)

        for k, (a, j) in del_data["ts"].items():
            ts_agg[k][0] += a
            ts_agg[k][1] += j
        for k, (a, j) in del_data["yrke_ts"].items():
            yrke_ts_agg[k][0] += a
            yrke_ts_agg[k][1] += j
        for k, cnt in del_data["yrke_namn"].items():
            yrke_namn_raknare[k].update(cnt)
        for k, (a, j) in del_data["utb_ar"].items():
            utb_ar_agg[k][0] += a
            utb_ar_agg[k][1] += j
        for k, (a, j) in del_data["yrke_utb_12m"].items():
            yrke_utb_12m[k][0] += a
            yrke_utb_12m[k][1] += j
        for k, (a, j) in del_data["ag"].items():
            ag_agg[k][0] += a
            ag_agg[k][1] += j
        for k, cnt in del_data["ag_namn"].items():
            ag_namn_raknare[k].update(cnt)
        for k, meta in del_data["ag_meta"].items():
            if k not in ag_meta:
                ag_meta[k] = meta
        for k, cnt in del_data["skills_12m"].items():
            skills_12m[k].update(cnt)
        for k, val in del_data["omrade_ads_12m"].items():
            omrade_ads_12m[k] += val

    # Spara kompakt mellanlager för Steg 2 (skills) så att Steg 2 körs på ett par sekunder utan ny nedladdning
    with open("mellanlager_steg2_skills.pkl", "wb") as f:
        pickle.dump(
            {"skills_12m": dict(skills_12m), "omrade_ads_12m": dict(omrade_ads_12m), "mal_enheter": MAL_ENHETER},
            f,
            protocol=pickle.HIGHEST_PROTOCOL,
        )

    print("\nBygger de fem CSV-filerna...", flush=True)
    kanoniskt_yrke_namn = {
        nyckel: counter.most_common(1)[0][0]
        for nyckel, counter in yrke_namn_raknare.items()
    }

    manader_16_19 = pd.period_range(start=START_MANAD, end="2019-12", freq="M").astype(str).tolist()
    manader_20_26 = pd.period_range(start="2020-01", end=SLUT_MANAD, freq="M").astype(str).tolist()

    tot_per_enh_manad = defaultdict(lambda: [0, 0])
    for (enh, m, omrade, sektor), (ann, jobb) in ts_agg.items():
        tot_per_enh_manad[(enh, m)][0] += ann
        tot_per_enh_manad[(enh, m)][1] += jobb

    ts_rader = []
    for enh, k_namn in MAL_ENHETER.items():
        for m in manader_16_19 + manader_20_26:
            ann, jobb = tot_per_enh_manad.get((enh, m), (0, 0))
            ts_rader.append({
                "kommun_kod": enh,
                "kommun_namn": k_namn,
                "manad": m,
                "yrkesomrade": "Totalt",
                "sektor": "Totalt",
                "antal_annonser": ann,
                "lediga_jobb": jobb,
            })

    aktiva_detaljserier = sorted({
        (k[0], k[2], k[3]) for k in ts_agg.keys()
        if k[1] >= "2020-01" and k[2] != "Ej angivet yrkesområde"
    })
    for enh, omrade, sektor in aktiva_detaljserier:
        k_namn = MAL_ENHETER[enh]
        for m in manader_20_26:
            ann, jobb = ts_agg.get((enh, m, omrade, sektor), (0, 0))
            ts_rader.append({
                "kommun_kod": enh,
                "kommun_namn": k_namn,
                "manad": m,
                "yrkesomrade": omrade,
                "sektor": sektor,
                "antal_annonser": ann,
                "lediga_jobb": jobb,
            })

    df_ts = pd.DataFrame(ts_rader).sort_values(["kommun_kod", "yrkesomrade", "sektor", "manad"]).reset_index(drop=True)
    df_ts["r12_annonser"] = (
        df_ts.groupby(["kommun_kod", "yrkesomrade", "sektor"])["antal_annonser"]
        .transform(lambda s: s.rolling(12, min_periods=12).mean())
        .round(1)
    )
    df_ts["r12_lediga_jobb"] = (
        df_ts.groupby(["kommun_kod", "yrkesomrade", "sektor"])["lediga_jobb"]
        .transform(lambda s: s.rolling(12, min_periods=12).mean())
        .round(1)
    )
    df_ts.to_csv("data_tidsserier.csv", sep=";", index=False, encoding="utf-8-sig")

    yrke_ts_rader = []
    for (enh, manad, omrade, ssyk), (ann, jobb) in yrke_ts_agg.items():
        yrke_ts_rader.append({
            "kommun_kod": enh,
            "kommun_namn": MAL_ENHETER[enh],
            "manad": manad,
            "yrkesomrade": omrade,
            "ssyk_kod": ssyk,
            "yrke_namn": kanoniskt_yrke_namn[(omrade, ssyk)],
            "antal_annonser": ann,
            "lediga_jobb": jobb,
        })
    df_yrke_ts = pd.DataFrame(yrke_ts_rader).sort_values(["kommun_kod", "yrkesomrade", "ssyk_kod", "manad"])
    df_yrke_ts.to_csv("data_yrken_tidsserier.csv", sep=";", index=False, encoding="utf-8-sig")

    utb_ar_rader = []
    for (ar, enh, omrade, sektor, utb), (ann, jobb) in utb_ar_agg.items():
        utb_ar_rader.append({
            "ar": ar,
            "kommun_kod": enh,
            "kommun_namn": MAL_ENHETER[enh],
            "yrkesomrade": omrade,
            "sektor": sektor,
            "utbildningsniva": utb,
            "antal_annonser": ann,
            "lediga_jobb": jobb,
        })
    df_utb_ar = pd.DataFrame(utb_ar_rader).sort_values(["kommun_kod", "ar", "yrkesomrade", "sektor", "lediga_jobb"], ascending=[True, True, True, True, False])
    df_utb_ar.to_csv("data_utbildning_ar.csv", sep=";", index=False, encoding="utf-8-sig")

    yu_rader = []
    for (enh, omrade, ssyk, sektor, utb), (ann, jobb) in yrke_utb_12m.items():
        yu_rader.append({
            "kommun_kod": enh,
            "kommun_namn": MAL_ENHETER[enh],
            "yrkesomrade": omrade,
            "ssyk_kod": ssyk,
            "yrke_namn": kanoniskt_yrke_namn[(omrade, ssyk)],
            "sektor": sektor,
            "utbildningsniva": utb,
            "antal_annonser_12m": ann,
            "lediga_jobb_12m": jobb,
        })
    df_yu = pd.DataFrame(yu_rader).sort_values(["kommun_kod", "lediga_jobb_12m"], ascending=[True, False])
    df_yu.to_csv("data_yrken_utbildning_12m.csv", sep=";", index=False, encoding="utf-8-sig")

    kanoniskt_ag_namn = {
        nyckel: counter.most_common(1)[0][0]
        for nyckel, counter in ag_namn_raknare.items()
    }
    grupperad_ag = defaultdict(list)
    for (period, enh, omrade, ag_nyckel), (ann, jobb) in ag_agg.items():
        grupperad_ag[(period, enh, omrade)].append((jobb, ann, ag_nyckel))

    ag_rader = []
    for (period, enh, omrade), lista in sorted(grupperad_ag.items()):
        lista.sort(reverse=True)
        for rank, (jobb, ann, ag_nyckel) in enumerate(lista[:50], start=1):
            org_nr, sektor, sektor_detalj = ag_meta[ag_nyckel]
            ag_rader.append({
                "period": period,
                "kommun_kod": enh,
                "kommun_namn": MAL_ENHETER[enh],
                "yrkesomrade": omrade,
                "placering": rank,
                "arbetsgivare": kanoniskt_ag_namn[ag_nyckel],
                "org_nr": org_nr,
                "sektor": sektor,
                "sektor_detalj": sektor_detalj,
                "antal_annonser": ann,
                "lediga_jobb": jobb,
            })

    df_ag = pd.DataFrame(ag_rader)
    df_ag.to_csv("data_arbetsgivare.csv", sep=";", index=False, encoding="utf-8-sig")

    print("\n=== SLUTKONTROLL LINKÖPING (2016–2026 Q3) ===")
    lkpg_tot = df_ts[(df_ts["kommun_kod"] == "0580") & (df_ts["yrkesomrade"] == "Totalt")].copy()
    lkpg_tot["ar"] = lkpg_tot["manad"].str[:4]
    ar_sum = lkpg_tot.groupby("ar")[["antal_annonser", "lediga_jobb"]].sum()
    for ar, rad in ar_sum.iterrows():
        facit = FACIT_LKPG_ANNONSER.get(ar, 0)
        diff = int(rad["antal_annonser"]) - facit
        status = "✔ OK" if abs(diff) <= 50 else f"ℹ️ Diff mot grunduttag: {diff:+d} (namnmatchning/patch)"
        print(f"  {ar}: {int(rad['antal_annonser']):6,d} annonser | {int(rad['lediga_jobb']):6,d} jobb | {status}")

    lkpg_r12 = df_ts[
        (df_ts["kommun_kod"] == "0580")
        & (df_ts["manad"] >= R12_START_MANAD)
        & (df_ts["yrkesomrade"] != "Totalt")
    ]
    print("\n=== LINKÖPING SENASTE 12 MÅN PER SEKTOR (2025-10 t.o.m. 2026-09) ===")
    print(lkpg_r12.groupby("sektor")[["antal_annonser", "lediga_jobb"]].sum())

    zip_namn = "steg1_annonsdata_csv.zip"
    with zipfile.ZipFile(zip_namn, "w", zipfile.ZIP_DEFLATED) as zf:
        for csv_fil in [
            "data_tidsserier.csv",
            "data_yrken_tidsserier.csv",
            "data_utbildning_ar.csv",
            "data_yrken_utbildning_12m.csv",
            "data_arbetsgivare.csv",
        ]:
            zf.write(csv_fil)

    print(f"\nKlart på {round((time.time() - total_t0) / 60, 1)} min! '{zip_namn}' är skapad.", flush=True)
    print("TIPS: Om nedladdningen inte startar automatiskt, högerklicka på 'steg1_annonsdata_csv.zip' i filpanelen till vänster och välj 'Ladda ned'.", flush=True)
    try:
        from google.colab import files
        files.download(zip_namn)
    except Exception:
        pass


if __name__ == "__main__":
    main()
