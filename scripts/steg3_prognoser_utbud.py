from collections import defaultdict
import io
import json
import os
import re
import time
import xml.etree.ElementTree as ET
import zipfile
import pandas as pd
import requests

TAXONOMY_GQL_URL = "https://taxonomy.api.jobtechdev.se/v1/taxonomy/graphql"

YB_JSON_KANDIDATER = [
    "https://data.arbetsformedlingen.se/prognoser/yrkesbarometer.json",
    "https://data.jobtechdev.se/prognoser/yrkesbarometer.json",
]

AF_TIDIGARE_STAT_URL = "https://arbetsformedlingen.se/statistik/sok-statistik/tidigare-statistik"

# SCB Regionala trender och prognoser 2025 -> 2040 (Riket + Län inkl. Östergötlands län 05)
SCB_REGTOP_SIDOR = [
    "https://www.scb.se/hitta-statistik/statistik-efter-amne/utbildning-samt-forskning-inom-hogskolan/analyser-och-prognoser-om-utbildning-och-arbetsmarknad/trender-och-prognoser-om-utbildning-och-arbetsmarknad/",
    "https://www.scb.se/hitta-statistik/statistik-efter-amne/utbildning-samt-forskning-inom-hogskolan/analyser-och-prognoser-om-utbildning-och-arbetsmarknad/trender-och-prognoser-om-utbildning-och-arbetsmarknad/produktrelaterat/aktuellt/regionala-trender-och-prognoser/",
]
SCB_REGTOP_FALLBACK_RIKET = "https://www.scb.se/contentassets/04cf1ee0f04b4c06a6e62d22d78e8d4c/tabellpaket_regtop2025_riket_260525.xlsx"
SCB_REGTOP_FALLBACK_LAN = "https://www.scb.se/contentassets/04cf1ee0f04b4c06a6e62d22d78e8d4c/tabellpaket_regtop2025_260525.xlsx"

SLUT_MANAD = "2026-09"  # Matchar Platsbanksdatan (2026 Q3); sätt till None om du även vill ta med okt-nov 2026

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
KOMMUN_NAMN_TILL_KOD = {v.lower(): k for k, v in ALLA_ENSKILDA_KOMMUNER.items()}

# Kanoniska yrkesområdesnamn (identiska med Steg 1!)
KANONISKT_OMRADE_MAP = {
    "administration, ekonomi, juridik": "Administration, ekonomi, juridik",
    "bygg och anläggning": "Bygg och anläggning",
    "chefer och verksamhetsledare": "Chefer och verksamhetsledare",
    "data/it": "Data/IT",
    "försäljning, inköp, marknadsföring": "Försäljning, inköp, marknadsföring",
    "hantverk": "Hantverk",
    "hantverksyrken": "Hantverk",
    "hotell, restaurang, storhushåll": "Hotell, restaurang, storhushåll",
    "hälso- och sjukvård": "Hälso- och sjukvård",
    "industriell tillverkning": "Industriell tillverkning",
    "installation, drift, underhåll": "Installation, drift, underhåll",
    "kropp och skönhetsvård": "Kropp och skönhetsvård",
    "kultur, media, design": "Kultur, media, design",
    "militära yrken": "Militära yrken",
    "militärt arbete": "Militära yrken",
    "naturbruk": "Naturbruk",
    "naturvetenskap": "Naturvetenskap",
    "naturvetenskapligt arbete": "Naturvetenskap",
    "pedagogik": "Pedagogik",
    "pedagogiskt arbete": "Pedagogik",
    "sanering och renhållning": "Sanering och renhållning",
    "socialt arbete": "Yrken med social inriktning",
    "yrken med social inriktning": "Yrken med social inriktning",
    "säkerhet och bevakning": "Säkerhet och bevakning",
    "säkerhetsarbete": "Säkerhet och bevakning",
    "tekniskt arbete": "Yrken med teknisk inriktning",
    "yrken med teknisk inriktning": "Yrken med teknisk inriktning",
    "transport": "Transport, distribution, lager",
    "transport, distribution, lager": "Transport, distribution, lager",
}

CELL_TAG_RE = re.compile(rb'<(x|n|s|m|b|d|e)(?:\s+v="([^"]*)")?[^/>]*/>')

session = requests.Session()
session.headers.update({"User-Agent": "LinkopingAnalys-Steg3/2.0"})


def normalisera_yrkesomrade(raw_namn):
    if raw_namn is None or pd.isna(raw_namn):
        return "Okänt / ej yrkesbestämt"
    s = re.sub(r"\s+", " ", str(raw_namn).strip())
    low = s.lower()
    if low in KANONISKT_OMRADE_MAP:
        return KANONISKT_OMRADE_MAP[low]
    if any(w in low for w in ("totalt", "samtliga")):
        return "Totalt"
    if any(w in low for w in ("okänt", "uppgift saknas", "ej angiv", "utan yrke", "övriga")):
        return "Okänt / ej yrkesbestämt"
    return s


# ==============================================================================
# TAXONOMI: SSYK-4 -> YRKESOMRÅDE & NAMN FRÅN JOBTECH TAXONOMY API
# ==============================================================================
def hamta_ssyk_taxonomi():
    ssyk_till_info = {}
    gql_query = """
    query {
      concepts(type: "ssyk-level-4") {
        preferred_label
        ssyk_code_2012
        broader(type: "occupation-field") {
          preferred_label
        }
      }
    }
    """
    try:
        r = session.get(TAXONOMY_GQL_URL, params={"query": gql_query}, timeout=25)
        if r.ok:
            for c in r.json().get("data", {}).get("concepts", []):
                kod = str(c.get("ssyk_code_2012") or "").strip().zfill(4)
                namn = str(c.get("preferred_label") or "").strip()
                broader = c.get("broader") or []
                omr_raw = broader[0].get("preferred_label", "") if broader else ""
                omr = normalisera_yrkesomrade(omr_raw) if omr_raw else "Övrigt"
                if len(kod) == 4 and kod.isdigit():
                    ssyk_till_info[kod] = {"yrke_namn": namn, "yrkesomrade": omr}
            if ssyk_till_info:
                print(f"  ✔ Hämtade {len(ssyk_till_info)} SSYK-4-yrken och yrkesområden från JobTech Taxonomy API.", flush=True)
    except Exception as e:
        print(f"  ℹ️ Kunde inte nå JobTech Taxonomy GraphQL ({e}).", flush=True)
    return ssyk_till_info


# ==============================================================================
# DEL 1: AF:S YRKESBAROMETER (ÖSTERGÖTLANDS LÄN '05' & RIKET '0000')
# ==============================================================================
def hamta_yrkesbarometer(ssyk_taxonomi):
    print("\n[1/3] Hämtar Arbetsförmedlingens Yrkesbarometer (Riket & Östergötlands län)...", flush=True)
    if os.path.exists("data_yrkesbarometer.csv"):
        df_ex = pd.read_csv("data_yrkesbarometer.csv", sep=";", dtype=str)
        if len(df_ex) >= 400:
            print(f"  ✔ Återanvänder redan skapad 'data_yrkesbarometer.csv' ({len(df_ex):,} rader).", flush=True)
            return df_ex

    raw_lista = None
    vald_kalla = ""
    for url in YB_JSON_KANDIDATER:
        try:
            r = session.get(url, timeout=30)
            if r.ok:
                js = r.json()
                if isinstance(js, list) and len(js) > 50:
                    raw_lista, vald_kalla = js, url
                    break
                if isinstance(js, dict):
                    for v in js.values():
                        if isinstance(v, list) and len(v) > 50:
                            raw_lista, vald_kalla = v, url
                            break
                if raw_lista:
                    break
        except Exception:
            continue

    rader = []
    if raw_lista:
        print(f"  ✔ Läste Yrkesbarometer-JSON ({len(raw_lista):,} poster) från {vald_kalla}", flush=True)
        for p in raw_lista:
            if not isinstance(p, dict):
                continue
            lan_raw = str(p.get("lan") or p.get("lan_kod") or p.get("region_kod") or p.get("region") or "").strip()
            lan_namn_raw = str(p.get("lan_namn") or p.get("region_namn") or "").strip().lower()

            if lan_raw in ("00", "0000", "0") or lan_raw.lower() in ("riket", "hela riket", "sverige") or lan_namn_raw in ("riket", "hela riket"):
                enh = "0000"
            elif lan_raw in ("05", "5") or "östergötland" in lan_raw.lower() or "östergötland" in lan_namn_raw:
                enh = "05"
            else:
                continue

            ssyk_raw = str(p.get("ssyk") or p.get("ssyk_kod") or p.get("ssyk_code") or "").strip()
            m_ssyk = re.search(r"(\d{3,4})", ssyk_raw)
            if not m_ssyk:
                continue
            ssyk = m_ssyk.group(1).zfill(4)

            tax = ssyk_taxonomi.get(ssyk, {})
            yrke_namn = str(p.get("ssyk_text") or p.get("yrkesbenamning") or p.get("yrke") or tax.get("yrke_namn") or "").strip()
            omrade_raw = p.get("yrkesomrade") or p.get("occupation_field") or tax.get("yrkesomrade") or ""
            if isinstance(omrade_raw, list):
                omrade_raw = omrade_raw[0] if omrade_raw else ""
            omrade = normalisera_yrkesomrade(omrade_raw) if omrade_raw else tax.get("yrkesomrade", "Övrigt")

            rader.append({
                "region_kod": enh,
                "region_namn": MAL_ENHETER[enh],
                "yrkesomrade": omrade,
                "ssyk_kod": ssyk,
                "yrke_namn": yrke_namn,
                "delyrke_inriktning": str(p.get("yrkesroll") or p.get("delyrke") or p.get("inriktning") or "").strip(),
                "jobbmojligheter_nulage": str(p.get("jobbmojligheter") or p.get("nulage") or p.get("bedomning_nulage") or "").strip(),
                "rekryteringslage": str(p.get("rekryteringslage") or p.get("brist_overskott") or "").strip(),
                "prognos_5_ar": str(p.get("prognos") or p.get("framtid") or p.get("prognos_5_ar") or "").strip(),
                "barometer_omgang": str(p.get("omgang") or p.get("ar") or p.get("period") or "").strip(),
            })

    df_yb = pd.DataFrame(rader)
    if not df_yb.empty:
        omg = sorted([o for o in df_yb["barometer_omgang"].unique() if o])
        if len(omg) > 1:
            df_yb = df_yb[df_yb["barometer_omgang"] == omg[-1]].copy()
        df_yb = df_yb.drop_duplicates().sort_values(["region_kod", "yrkesomrade", "ssyk_kod"]).reset_index(drop=True)
        df_yb.to_csv("data_yrkesbarometer.csv", sep=";", index=False, encoding="utf-8-sig")
        print(f"  ✔ Sparade 'data_yrkesbarometer.csv' ({len(df_yb):,} rader).", flush=True)
    return df_yb


# ==============================================================================
# DEL 2: INSKRIVNA ARBETSLÖSA PER YRKESOMRÅDE – STREAMAD PIVOTCACHE-LÄSARE
# ==============================================================================
def _tolka_kommun_kod_fran_pivot_item(s):
    if not s:
        return ""
    st = str(s).strip()
    m4 = re.match(r"^(\d{4})\b", st)
    if m4 and m4.group(1) in ALLA_ENSKILDA_KOMMUNER:
        return m4.group(1)
    ren = re.sub(r"^\d+\s*[-:]?\s*", "", st).strip()
    ren = re.sub(r"s?\s+kommun$", "", ren, flags=re.I).strip().lower()
    return KOMMUN_NAMN_TILL_KOD.get(ren, "")


def _tolka_lan_05_fran_pivot_item(s):
    if not s:
        return False
    st = str(s).strip().lower()
    if re.match(r"^0?5\b", st) or "östergötland" in st:
        return True
    return False


def parsa_af_pivotcache_xlsx(xlsx_bytes):
    """
    Läser det inbäddade rådatasetet i xl/pivotCache/ inuti AF:s Excel-fil via snabb byte-streaming.
    Aggregerar samtidigt:
      - Samtliga 23 målkommuner (inkl. Östergötlands 13 kommuner och Sveriges 12 största)
      - Östergötlands län ('05')
      - Riket ('0000')
    och stämmer av Rikets kontrollsumma direkt mot Blad1!
    """
    t0 = time.time()
    # Läs kontrollvärde från Blad1 (Administration, ekonomi, juridik 2021-01 i Riket) för validering
    kontroll_blad1 = None
    try:
        df_b1 = pd.read_excel(io.BytesIO(xlsx_bytes), sheet_name=0, header=None, nrows=15)
        for r_i in range(len(df_b1)):
            if str(df_b1.iloc[r_i, 0]).strip().lower() == "administration, ekonomi, juridik":
                kontroll_blad1 = int(round(float(df_b1.iloc[r_i, 1])))
                break
    except Exception:
        pass

    with zipfile.ZipFile(io.BytesIO(xlsx_bytes), "r") as zf:
        pcd_namn = next(n for n in zf.namelist() if "pivotCacheDefinition" in n and n.endswith(".xml"))
        pcr_namn = next(n for n in zf.namelist() if "pivotCacheRecords" in n and n.endswith(".xml"))

        root = ET.fromstring(zf.read(pcd_namn))
        ns_strip = lambda tag: tag.split("}", 1)[-1] if "}" in tag else tag

        fields = []
        shared_items = []
        for cf in root.iter():
            if ns_strip(cf.tag) == "cacheField":
                fields.append(cf.attrib.get("name", "").strip().upper())
                s_list = []
                for child in cf:
                    if ns_strip(child.tag) == "sharedItems":
                        for it in child:
                            if ns_strip(it.tag) == "m":
                                s_list.append("")
                            else:
                                s_list.append(it.attrib.get("v", ""))
                shared_items.append(s_list)

        idx_per = fields.index("PERIOD")
        idx_omr = fields.index("YRKESOMRÅDE")
        idx_lan = fields.index("LÄN")
        idx_kom = fields.index("KOMMUN")
        idx_kva = fields.index("KVAR")
        ant_falt = len(fields)

        # Förberäkna blixtsnabba index-uppslagstabeller (så vi aldrig gör strängsökning i inre loopen!)
        per_map = []
        for p_str in shared_items[idx_per]:
            m = re.search(r"(20\d{2})[-M_/\s]?(0[1-9]|1[0-2])", str(p_str))
            man = f"{m.group(1)}-{m.group(2)}" if m else ""
            if man and SLUT_MANAD and man > SLUT_MANAD:
                man = ""  # Filtrera vid 2026-09 så tidsserien slutar på samma månad som Platsbanken
            per_map.append(man)

        omr_map = [normalisera_yrkesomrade(o_str) for o_str in shared_items[idx_omr]]
        kom_map = [_tolka_kommun_kod_fran_pivot_item(k_str) for k_str in shared_items[idx_kom]]
        lan_is_05 = [_tolka_lan_05_fran_pivot_item(l_str) for l_str in shared_items[idx_lan]]

        agg = defaultdict(int)
        antal_poster = 0

        with zf.open(pcr_namn) as raw_stream:
            buf = b""
            while True:
                chunk = raw_stream.read(8 * 1024 * 1024)
                if not chunk:
                    break
                buf += chunk
                parts = buf.split(b"</r>")
                buf = parts.pop()

                for p in parts:
                    r_pos = p.find(b"<r>")
                    if r_pos == -1:
                        continue
                    body = p[r_pos + 3:]
                    antal_poster += 1

                    # Snabbspår (~99 % av raderna saknar tomma <m/>-taggar)
                    if b"<m" not in body:
                        segs = body.split(b'v="')
                        if len(segs) == ant_falt + 1:
                            p_i = int(segs[idx_per + 1].split(b'"', 1)[0])
                            manad = per_map[p_i] if p_i < len(per_map) else ""
                            if not manad:
                                continue

                            kvar_raw = segs[idx_kva + 1].split(b'"', 1)[0]
                            kvar = int(kvar_raw) if kvar_raw.isdigit() else int(round(float(kvar_raw)))
                            if kvar == 0:
                                continue

                            o_i = int(segs[idx_omr + 1].split(b'"', 1)[0])
                            omrade = omr_map[o_i] if o_i < len(omr_map) else "Okänt / ej yrkesbestämt"

                            # 1) Riket ('0000')
                            agg[("0000", manad, omrade)] += kvar

                            # 2) Län '05' (Östergötlands län)
                            l_i = int(segs[idx_lan + 1].split(b'"', 1)[0])
                            if l_i < len(lan_is_05) and lan_is_05[l_i]:
                                agg[("05", manad, omrade)] += kvar

                            # 3) Målkommun (23 st)
                            k_i = int(segs[idx_kom + 1].split(b'"', 1)[0])
                            if k_i < len(kom_map):
                                kkod = kom_map[k_i]
                                if kkod:
                                    agg[(kkod, manad, omrade)] += kvar
                            continue

                    # Reservspår för rader som innehåller saknade värden (<m/>)
                    taggar = CELL_TAG_RE.findall(body)
                    if len(taggar) != ant_falt:
                        continue

                    t_per, v_per = taggar[idx_per]
                    if t_per == b"x":
                        p_i = int(v_per)
                        manad = per_map[p_i] if p_i < len(per_map) else ""
                    else:
                        manad = v_per.decode("utf-8", "ignore")[:7]
                        if SLUT_MANAD and manad > SLUT_MANAD:
                            manad = ""
                    if not manad:
                        continue

                    t_kva, v_kva = taggar[idx_kva]
                    if t_kva == b"m" or not v_kva:
                        continue
                    kvar = int(v_kva) if v_kva.isdigit() else int(round(float(v_kva)))
                    if kvar == 0:
                        continue

                    t_omr, v_omr = taggar[idx_omr]
                    if t_omr == b"x":
                        o_i = int(v_omr)
                        omrade = omr_map[o_i] if o_i < len(omr_map) else "Okänt / ej yrkesbestämt"
                    else:
                        omrade = normalisera_yrkesomrade(v_omr.decode("utf-8", "ignore"))

                    agg[("0000", manad, omrade)] += kvar

                    t_lan, v_lan = taggar[idx_lan]
                    if t_lan == b"x":
                        l_i = int(v_lan)
                        if l_i < len(lan_is_05) and lan_is_05[l_i]:
                            agg[("05", manad, omrade)] += kvar
                    elif t_lan != b"m" and _tolka_lan_05_fran_pivot_item(v_lan.decode("utf-8", "ignore")):
                        agg[("05", manad, omrade)] += kvar

                    t_kom, v_kom = taggar[idx_kom]
                    if t_kom == b"x":
                        k_i = int(v_kom)
                        kkod = kom_map[k_i] if k_i < len(kom_map) else ""
                    elif t_kom != b"m":
                        kkod = _tolka_kommun_kod_fran_pivot_item(v_kom.decode("utf-8", "ignore"))
                    else:
                        kkod = ""
                    if kkod:
                        agg[(kkod, manad, omrade)] += kvar

    dt = round(time.time() - t0, 1)
    print(f"  ✔ Läste {antal_poster:,} rader ur AF:s inbäddade PivotCache på {dt}s.", flush=True)

    # Kontrollera exakt mot Blad1!
    riket_adm_2101 = agg.get(("0000", "2021-01", "Administration, ekonomi, juridik"), 0)
    if kontroll_blad1 is not None:
        diff = riket_adm_2101 - kontroll_blad1
        status = "✔ EXAKT MATCH" if diff == 0 else f"⚠️ Diff={diff:+d}"
        print(
            f"  ✔ Validering mot Blad1 (Riket 2021-01, Admin/ekonomi/juridik): "
            f"PivotCache={riket_adm_2101:,} vs Blad1={kontroll_blad1:,} ({status})",
            flush=True,
        )

    return agg


def hamta_inskrivna_arbetslosa():
    print("\n[2/3] Hämtar Arbetsförmedlingens inskrivna arbetslösa per yrkesområde (alla 25 enheter)...", flush=True)
    hr = session.get(AF_TIDIGARE_STAT_URL, timeout=25)
    hr.raise_for_status()

    # Välj ENBART web-arbetslosa-yrkesomrade-*.xlsx (INTE web-allajobb-yrkesomrade!)
    lankar = [
        requests.compat.urljoin("https://arbetsformedlingen.se", l)
        for l in re.findall(r'href=["\']([^"\']*web-arbetslosa-yrkesomrade[^"\']*\.xlsx)["\']', hr.text, re.I)
    ]
    if not lankar:
        raise RuntimeError("Hittade inte länken till 'web-arbetslosa-yrkesomrade-*.xlsx' på AF:s statistiksida.")

    vald_url = lankar[0]
    print(f"  ✔ Laddar ner {os.path.basename(vald_url)}...", flush=True)
    fr = session.get(vald_url, timeout=60)
    fr.raise_for_status()

    agg = parsa_af_pivotcache_xlsx(fr.content)

    # Fyll komplett matris (alla 25 enheter x alla månader x alla yrkesområden inkl. 'Totalt') så 0-månader ej saknas
    alla_manader = sorted({m for (_, m, _) in agg.keys()})
    alla_omraden = sorted({o for (_, _, o) in agg.keys() if o != "Totalt"})

    ut_rader = []
    for enh, knamn in sorted(MAL_ENHETER.items()):
        for m in alla_manader:
            tot_m = 0
            for omr in alla_omraden:
                v = agg.get((enh, m, omr), 0)
                tot_m += v
                ut_rader.append({
                    "kommun_kod": enh,
                    "kommun_namn": knamn,
                    "manad": m,
                    "yrkesomrade": omr,
                    "inskrivna_arbetslosa": v,
                })
            ut_rader.append({
                "kommun_kod": enh,
                "kommun_namn": knamn,
                "manad": m,
                "yrkesomrade": "Totalt",
                "inskrivna_arbetslosa": tot_m,
            })

    df_arb = pd.DataFrame(ut_rader).sort_values(["kommun_kod", "yrkesomrade", "manad"]).reset_index(drop=True)
    df_arb["r12_arbetslosa"] = (
        df_arb.groupby(["kommun_kod", "yrkesomrade"])["inskrivna_arbetslosa"]
        .transform(lambda s: s.rolling(12, min_periods=12).mean())
        .round(1)
    )
    df_arb.to_csv("data_arbetslosa_yrkesomrade.csv", sep=";", index=False, encoding="utf-8-sig")
    print(f"  ✔ Sparade 'data_arbetslosa_yrkesomrade.csv' ({len(df_arb):,} rader, {alla_manader[0]}..{alla_manader[-1]}).", flush=True)
    return df_arb


# ==============================================================================
# DEL 3: SCB REGIONALA TRENDER OCH PROGNOSER 2025 -> 2040 (RIKET & ÖSTERGÖTLAND)
# ==============================================================================
def mappa_sun_text_till_yrkesomraden(utb_kod, utb_text):
    tl = (str(utb_kod) + " " + str(utb_text)).lower()

    regler = [
        (("systemvetenskap", "datavetenskap", "data/it", "it-utbildning", "mjukvar", "programmer", "nätverksteknik"), "Data/IT"),
        (("civilingenjör", "högskoleingenjör", "ingenjör", "teknik och tillverkning", "arkitekt", "maskinteknik", "elektroteknik", "teknisk"), "Yrken med teknisk inriktning"),
        (("bygg", "anläggning", "träteknik", "målare", "murare"), "Bygg och anläggning"),
        (("el och energi", "vvs", "fastighet", "drift", "underhåll", "installation", "styr- och regler"), "Installation, drift, underhåll"),
        (("industri", "svets", "cnc", "verkstad", "processteknik", "livsmedel"), "Industriell tillverkning"),
        (("fordon", "transport", "sjöfart", "logistik", "flyg", "lokförar"), "Transport, distribution, lager"),
        (("lärar", "förskollärar", "fritidshem", "fritidspedagog", "pedagog", "specialpedagog", "studie- och yrkesvägled", "ämneslärar", "grundlärar", "yrkeslärar"), "Pedagogik"),
        (("läkar", "sjukskötersk", "underskötersk", "vård och omsorg", "tandläkar", "tandhygien", "tandskötersk", "apotekar", "receptarie", "fysioterapeut", "arbetsterapeut", "barnmorsk", "biomedicin", "röntgensjuksköt", "psykolog", "logoped", "optiker", "hälso- och sjukvård", "medicinsk"), "Hälso- och sjukvård"),
        (("socionom", "socialt arbete", "social omsorg", "behandlingspedagog", "fritidsledar", "teologi", "präst", "diakon", "barn och fritid"), "Yrken med social inriktning"),
        (("ekonom", "jurist", "juridik", "rättsvetenskap", "samhällsvetenskap", "beteendevetenskap", "personalvetar", "administration", "redovisning", "handel och administration"), "Administration, ekonomi, juridik"),
        (("marknadsför", "försäljning", "handel", "inköp", "mäklar", "butik"), "Försäljning, inköp, marknadsföring"),
        (("naturvetenskap", "biologi", "kemi", "fysik", "matematik", "geovetenskap", "miljövetenskap", "statistik"), "Naturvetenskap"),
        (("journalist", "media", "kommunikation", "design", "konst", "musik", "teater", "kultur", "humaniora", "språk", "bibliotek", "estetisk"), "Kultur, media, design"),
        (("hotell", "restaurang", "turism", "kock", "servering", "bageri"), "Hotell, restaurang, storhushåll"),
        (("lantbruk", "skogsbruk", "trädgård", "djur", "agronom", "jägmästar", "veterinär", "naturbruk"), "Naturbruk"),
        (("polis", "väktar", "skydd", "räddning", "brand", "säkerhet", "tull"), "Säkerhet och bevakning"),
        (("frisör", "hudterapeut", "skönhet", "hantverksprogrammet"), "Hantverk"),
    ]

    matchade = []
    for nyckelord, omrade in regler:
        if any(ord_ in tl for ord_ in nyckelord):
            if omrade not in matchade:
                matchade.append(omrade)

    if not matchade:
        return "Allmän utbildning / flera yrkesområden", ""
    return matchade[0], ", ".join(matchade[1:])


def _hitta_scb_regtop_urls():
    riket_url = None
    lan_url = None
    for sida in SCB_REGTOP_SIDOR:
        try:
            rs = session.get(sida, timeout=25)
            if not rs.ok:
                continue
            for l in re.findall(r'href=["\']([^"\']*tabellpaket_regtop[^"\']*\.xlsx)["\']', rs.text, re.I):
                full_u = requests.compat.urljoin("https://www.scb.se", l)
                if "riket" in os.path.basename(full_u).lower():
                    riket_url = riket_url or full_u
                else:
                    lan_url = lan_url or full_u
        except Exception:
            continue
    return riket_url or SCB_REGTOP_FALLBACK_RIKET, lan_url or SCB_REGTOP_FALLBACK_LAN


def _las_scb_flik_med_dynamisk_header(xls, flik_namn, nyckel_ord=("utbildnings", "tillgång", "efterfrågan")):
    df_top = xls.parse(flik_namn, header=None, nrows=15)
    header_rad = 4
    for r_i in range(len(df_top)):
        rad_txt = " ".join(str(x).lower() for x in df_top.iloc[r_i].values if pd.notna(x))
        if sum(1 for k in nyckel_ord if k in rad_txt) >= 2:
            header_rad = r_i
            break
    df = xls.parse(flik_namn, header=header_rad).dropna(how="all")
    df.columns = [re.sub(r"\s+", " ", str(c).strip()) for c in df.columns]
    return df


def _tolka_tal(v):
    if v is None or pd.isna(v):
        return None
    s = str(v).strip().replace("\xa0", "").replace(" ", "").replace("−", "-")
    if s in ("", ".", "..", "-"):
        return None
    s = s.replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def hamta_scb_prognoser_2040():
    print("\n[3/3] Hämtar SCB:s Regionala trender och prognoser 2025 -> 2040 (Riket & Östergötlands län)...", flush=True)
    riket_url, lan_url = _hitta_scb_regtop_urls()

    sammanfattning_rader = []
    tidsserie_rader = []

    for mal_enh, url, etikett in [
        ("0000", riket_url, "Riket"),
        ("05", lan_url, "Östergötlands län"),
    ]:
        print(f"  ✔ Laddar ner SCB-tabellpaket för {etikett}: {os.path.basename(url)}...", flush=True)
        b = session.get(url, timeout=90).content
        xls = pd.ExcelFile(io.BytesIO(b))

        # --- A) Tab_1a: Sammanfattande bedömning & balanstal år 2040 ---
        df_1a = _las_scb_flik_med_dynamisk_header(xls, "Tab_1a", ("utbildnings", "tillgång"))
        cols_1a = list(df_1a.columns)
        reg_col = cols_1a[0]
        utb_kod_col = next(c for c in cols_1a if "utbildnings" in c.lower() and "text" not in c.lower())
        utb_txt_col = next(c for c in cols_1a if "text" in c.lower() or ("utbildningsgrupp" in c.lower() and c != utb_kod_col))
        t23_col = next((c for c in cols_1a if "tillgång" in c.lower() and "2023" in c), None)
        e23_col = next((c for c in cols_1a if "efterfrågan" in c.lower() and "2023" in c), None)
        t40_col = next((c for c in cols_1a if "tillgång" in c.lower() and "2040" in c), None)
        e40_col = next((c for c in cols_1a if "efterfrågan" in c.lower() and "2040" in c), None)
        bal_col = next((c for c in cols_1a if "balanstal" in c.lower()), None)
        nulage_col = next((c for c in cols_1a if "början" in c.lower() and "bedömning" in c.lower()), None)
        bed40_col = next((c for c in cols_1a if "2040" in c.lower() and "bedömning" in c.lower()), cols_1a[-1])

        for _, row in df_1a.iterrows():
            rk = str(row.get(reg_col, "")).strip().zfill(2)
            if mal_enh == "0000" and rk not in ("00", "0000"):
                continue
            if mal_enh == "05" and rk != "05":
                continue

            ukod = str(row.get(utb_kod_col, "")).strip()
            utxt = str(row.get(utb_txt_col, "")).strip()
            if not ukod or ukod.lower() == "nan":
                continue

            prim_omr, sek_omr = mappa_sun_text_till_yrkesomraden(ukod, utxt)
            t23 = _tolka_tal(row.get(t23_col)) if t23_col else None
            e23 = _tolka_tal(row.get(e23_col)) if e23_col else None
            t40 = _tolka_tal(row.get(t40_col)) if t40_col else None
            e40 = _tolka_tal(row.get(e40_col)) if e40_col else None
            bal = _tolka_tal(row.get(bal_col)) if bal_col else None
            efterfr_utv_pct = round(100.0 * (e40 - e23) / e23, 1) if (e40 is not None and e23 and e23 > 0) else None
            tillg_utv_pct = round(100.0 * (t40 - t23) / t23, 1) if (t40 is not None and t23 and t23 > 0) else None

            bed_start = str(row.get(nulage_col, "")).strip() if nulage_col and pd.notna(row.get(nulage_col)) else ""
            bed_2040 = str(row.get(bed40_col, "")).strip() if pd.notna(row.get(bed40_col)) else ""

            sammanfattning_rader.append({
                "region_kod": mal_enh,
                "region_namn": MAL_ENHETER[mal_enh],
                "primart_yrkesomrade": prim_omr,
                "sekundara_yrkesomraden": sek_omr,
                "utbildningsgrupp_kod": ukod,
                "utbildningsgrupp_namn": utxt,
                "tillgang_2023": int(round(t23)) if t23 is not None else None,
                "efterfragan_2023": int(round(e23)) if e23 is not None else None,
                "tillgang_2040": int(round(t40)) if t40 is not None else None,
                "efterfragan_2040": int(round(e40)) if e40 is not None else None,
                "tillgang_forandring_2023_2040_pct": tillg_utv_pct,
                "efterfragan_forandring_2023_2040_pct": efterfr_utv_pct,
                "balanstal_2040_pct": round(bal, 1) if bal is not None else None,
                "bedomning_vid_prognosstart": bed_start,
                "bedomning_2040": bed_2040,
            })

        # --- B) Tab_1b: Hela tidsserien 2010–2040 för Tillgång & Efterfrågan ---
        if "Tab_1b" in xls.sheet_names:
            df_1b = _las_scb_flik_med_dynamisk_header(xls, "Tab_1b", ("utbildnings", "år"))
            c1b = list(df_1b.columns)
            reg_b = c1b[0]
            uk_b = next((c for c in c1b if "utbildnings" in c.lower() and "text" not in c.lower()), None)
            ut_b = next((c for c in c1b if "text" in c.lower()), None)
            ar_b = next((c for c in c1b if c.lower() in ("år", "ar", "tid")), None)

            if uk_b and ar_b:
                # Identifiera sifferkolumner för tillgång och efterfrågan
                varde_kols = [
                    c for c in c1b
                    if any(w in c.lower() for w in ("tillgång", "efterfrågan"))
                    and "bedömning" not in c.lower()
                    and "hänsyn" not in c.lower()
                ]
                for _, row in df_1b.iterrows():
                    rk = str(row.get(reg_b, "")).strip().zfill(2)
                    if mal_enh == "0000" and rk not in ("00", "0000"):
                        continue
                    if mal_enh == "05" and rk != "05":
                        continue
                    ar_val = str(row.get(ar_b, "")).strip().split(".")[0]
                    if not re.match(r"^\d{4}$", ar_val):
                        continue
                    ukod = str(row.get(uk_b, "")).strip()
                    utxt = str(row.get(ut_b, "")).strip() if ut_b else ukod
                    prim_omr, _ = mappa_sun_text_till_yrkesomraden(ukod, utxt)

                    # Slå ihop historik + prognos till en ren kolumn för Tillgång och en för Efterfrågan
                    tillg_v = None
                    efterfr_v = None
                    for vk in varde_kols:
                        num = _tolka_tal(row.get(vk))
                        if num is None:
                            continue
                        if "tillgång" in vk.lower():
                            tillg_v = int(round(num))
                        elif "efterfrågan" in vk.lower():
                            efterfr_v = int(round(num))

                    if tillg_v is not None or efterfr_v is not None:
                        tidsserie_rader.append({
                            "region_kod": mal_enh,
                            "region_namn": MAL_ENHETER[mal_enh],
                            "primart_yrkesomrade": prim_omr,
                            "utbildningsgrupp_kod": ukod,
                            "utbildningsgrupp_namn": utxt,
                            "ar": ar_val,
                            "tillgang": tillg_v,
                            "efterfragan": efterfr_v,
                        })

    df_sum = pd.DataFrame(sammanfattning_rader).sort_values(
        ["region_kod", "primart_yrkesomrade", "balanstal_2040_pct"]
    ).reset_index(drop=True)
    df_sum.to_csv("data_scb_prognoser_2040.csv", sep=";", index=False, encoding="utf-8-sig")
    print(f"  ✔ Sparade 'data_scb_prognoser_2040.csv' ({len(df_sum):,} rader – Riket & Östergötlands län).", flush=True)

    df_ts = pd.DataFrame(tidsserie_rader)
    if not df_ts.empty:
        df_ts = df_ts.sort_values(["region_kod", "utbildningsgrupp_kod", "ar"]).reset_index(drop=True)
        df_ts.to_csv("data_scb_prognoser_tidsserie.csv", sep=";", index=False, encoding="utf-8-sig")
        print(f"  ✔ Sparade 'data_scb_prognoser_tidsserie.csv' ({len(df_ts):,} rader, 2010–2040).", flush=True)

    return df_sum, df_ts


def main():
    t0 = time.time()
    print("=== STEG 3 (KOMPLETT): YRKESBAROMETERN, INSKRIVNA ARBETSLÖSA & SCB PROGNOSER 2040 ===\n", flush=True)

    ssyk_tax = hamta_ssyk_taxonomi()
    df_yb = hamta_yrkesbarometer(ssyk_tax)
    df_arb = hamta_inskrivna_arbetslosa()
    df_scb_sum, df_scb_ts = hamta_scb_prognoser_2040()

    print("\n=== SLUTKONTROLL STEG 3 ===")
    if not df_yb.empty:
        print(
            f"  1. Yrkesbarometern: Östergötlands län = {len(df_yb[df_yb['region_kod'] == '05'])} yrken | "
            f"Riket = {len(df_yb[df_yb['region_kod'] == '0000'])} yrken"
        )

    if not df_arb.empty:
        sen_m = df_arb["manad"].max()
        lk_tot = df_arb[(df_arb["kommun_kod"] == "0580") & (df_arb["manad"] == sen_m) & (df_arb["yrkesomrade"] == "Totalt")]
        nk_tot = df_arb[(df_arb["kommun_kod"] == "0581") & (df_arb["manad"] == sen_m) & (df_arb["yrkesomrade"] == "Totalt")]
        og_tot = df_arb[(df_arb["kommun_kod"] == "05") & (df_arb["manad"] == sen_m) & (df_arb["yrkesomrade"] == "Totalt")]
        rk_tot = df_arb[(df_arb["kommun_kod"] == "0000") & (df_arb["manad"] == sen_m) & (df_arb["yrkesomrade"] == "Totalt")]
        print(
            f"  2. Inskrivna arbetslösa ({sen_m}): "
            f"Linköping = {int(lk_tot['inskrivna_arbetslosa'].iloc[0]):,} | "
            f"Norrköping = {int(nk_tot['inskrivna_arbetslosa'].iloc[0]):,} | "
            f"Östergötlands län = {int(og_tot['inskrivna_arbetslosa'].iloc[0]):,} | "
            f"Riket = {int(rk_tot['inskrivna_arbetslosa'].iloc[0]):,}"
        )
        print("\n     Topp 6 yrkesområden med flest inskrivna arbetslösa i Linköping (" + sen_m + "):")
        lk_top = df_arb[
            (df_arb["kommun_kod"] == "0580") & (df_arb["manad"] == sen_m) & (df_arb["yrkesomrade"] != "Totalt")
        ].sort_values("inskrivna_arbetslosa", ascending=False).head(6)
        for _, r in lk_top.iterrows():
            print(f"       • {r['yrkesomrade']}: {int(r['inskrivna_arbetslosa']):,} pers")

    if not df_scb_sum.empty:
        og_scb = df_scb_sum[df_scb_sum["region_kod"] == "05"]
        rk_scb = df_scb_sum[df_scb_sum["region_kod"] == "0000"]
        print(
            f"\n  3. SCB Regionala trender & prognoser 2040: "
            f"Östergötlands län = {len(og_scb)} utbildningsgrupper | Riket = {len(rk_scb)} utbildningsgrupper"
        )
        if not og_scb.empty:
            print("     Störst prognostiserad brist i Östergötlands län år 2040 (lägst balanstal %):")
            for _, r in og_scb.dropna(subset=["balanstal_2040_pct"]).sort_values("balanstal_2040_pct").head(6).iterrows():
                print(
                    f"       • {r['utbildningsgrupp_namn']} [{r['primart_yrkesomrade']}]: "
                    f"Balanstal {r['balanstal_2040_pct']:+.1f} % ({r['bedomning_2040']}) | "
                    f"Tillgång 2040={r['tillgang_2040']:,} vs Efterfrågan 2040={r['efterfragan_2040']:,}"
                )

    ut_filer = [
        fn for fn in (
            "data_yrkesbarometer.csv",
            "data_arbetslosa_yrkesomrade.csv",
            "data_scb_prognoser_2040.csv",
            "data_scb_prognoser_tidsserie.csv",
        )
        if os.path.exists(fn)
    ]

    zip_namn = "steg3_prognoser_utbud_csv.zip"
    with zipfile.ZipFile(zip_namn, "w", zipfile.ZIP_DEFLATED) as zf:
        for fn in ut_filer:
            zf.write(fn)

    print(f"\nKlart på {round(time.time() - t0, 1)} sek! Packade alla {len(ut_filer)} filer i '{zip_namn}'.", flush=True)
    print(f"TIPS: Om nedladdningen inte startar automatiskt, högerklicka på '{zip_namn}' i filpanelen till vänster och välj 'Ladda ned'.", flush=True)
    try:
        from google.colab import files
        files.download(zip_namn)
    except Exception:
        pass


if __name__ == "__main__":
    main()
