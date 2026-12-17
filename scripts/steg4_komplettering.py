from collections import defaultdict, deque
import io
import os
import re
import time
import xml.etree.ElementTree as ET
import zipfile
import pandas as pd
import requests

SCB_BASE_URL = "https://api.scb.se/OV0104/v1/doris/sv/ssd"
TAXONOMY_GQL_URL = "https://taxonomy.api.jobtechdev.se/v1/taxonomy/graphql"
AF_TIDIGARE_STAT_URL = "https://arbetsformedlingen.se/statistik/sok-statistik/tidigare-statistik"

SCB_REGTOP_SIDOR = [
    "https://www.scb.se/hitta-statistik/statistik-efter-amne/utbildning-samt-forskning-inom-hogskolan/analyser-och-prognoser-om-utbildning-och-arbetsmarknad/trender-och-prognoser-om-utbildning-och-arbetsmarknad/",
    "https://www.scb.se/hitta-statistik/statistik-efter-amne/utbildning-samt-forskning-inom-hogskolan/analyser-och-prognoser-om-utbildning-och-arbetsmarknad/trender-och-prognoser-om-utbildning-och-arbetsmarknad/produktrelaterat/aktuellt/regionala-trender-och-prognoser/",
]
SCB_REGTOP_FALLBACK_RIKET = "https://www.scb.se/contentassets/04cf1ee0f04b4c06a6e62d22d78e8d4c/tabellpaket_regtop2025_riket_260525.xlsx"
SCB_REGTOP_FALLBACK_LAN = "https://www.scb.se/contentassets/04cf1ee0f04b4c06a6e62d22d78e8d4c/tabellpaket_regtop2025_260525.xlsx"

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
    "kropps- och skönhetsvård": "Kropp och skönhetsvård",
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
session.headers.update({"User-Agent": "LinkopingAnalys-Steg4Komplettering/1.0"})
_scb_tider = deque()


def _scb_kvot():
    nu = time.time()
    while _scb_tider and (nu - _scb_tider[0] > 10.5):
        _scb_tider.popleft()
    if len(_scb_tider) >= 8:
        sov = 10.6 - (nu - _scb_tider[0])
        if sov > 0:
            time.sleep(sov)
    _scb_tider.append(time.time())


def scb_get(url, max_forsok=3):
    for f in range(1, max_forsok + 1):
        try:
            _scb_kvot()
            r = session.get(url, timeout=30)
            if r.status_code == 429:
                time.sleep(3.5 * f)
                continue
            r.raise_for_status()
            return r.json()
        except Exception:
            if f == max_forsok:
                raise
            time.sleep(1.5 * f)


def scb_post(url, payload, max_forsok=3):
    for f in range(1, max_forsok + 1):
        try:
            _scb_kvot()
            r = session.post(url, json=payload, timeout=90)
            if r.status_code == 429:
                time.sleep(4.0 * f)
                continue
            r.raise_for_status()
            return r.json()
        except Exception:
            if f == max_forsok:
                raise
            time.sleep(2.0 * f)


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


def ssyk_till_kvalifikationsniva(ssyk_kod):
    """Härleder formell kvalifikations-/utbildningsnivå enligt SSYK 2012 (1-siffrig huvudgrupp)."""
    s = str(ssyk_kod).strip()
    if not s or not s[0].isdigit():
        return "Okänd kvalifikationsnivå"
    d1 = s[0]
    if d1 == "2":
        return "Eftergymnasial utbildning 3 år eller längre"
    if d1 == "3":
        return "Eftergymnasial utbildning kortare än 3 år"
    if d1 == "1":
        return "Chefsyrken (vanligen eftergymnasial nivå)"
    if d1 == "0":
        return "Militära yrken"
    if d1 in ("4", "5", "6", "7", "8"):
        return "Gymnasial utbildning"
    if d1 == "9":
        return "Förgymnasial utbildning / kortare introduktion"
    return "Okänd kvalifikationsnivå"


def ratt_yrkesomrade_scb(ukod, utxt):
    tl = f"{ukod} {utxt}".lower()
    regler = [
        (("restaurang", "hotell", "turism", "kock", "servering", "bageri"), "Hotell, restaurang, storhushåll"),
        (("industritekn", "industri", "svets", "cnc", "verkstad", "processteknik"), "Industriell tillverkning"),
        (("vård- och omsorg", "vård och omsorg", "läkar", "sjukskötersk", "underskötersk", "tandläkar",
          "tandhygien", "tandskötersk", "apotekar", "receptarie", "fysioterapeut", "arbetsterapeut",
          "barnmorsk", "biomedicin", "röntgensjuksköt", "psykolog", "logoped", "optiker", "hälso- och sjukvård", "medicinsk"), "Hälso- och sjukvård"),
        (("systemvetenskap", "datavetenskap", "data/it", "it-utbildning", "mjukvar", "programmer", "nätverksteknik"), "Data/IT"),
        (("civilingenjör", "högskoleingenjör", "ingenjör", "teknik och tillverkning", "arkitekt", "maskinteknik", "elektroteknik", "teknikprogrammet", "teknisk"), "Yrken med teknisk inriktning"),
        (("bygg", "anläggning", "träteknik", "målare", "murare"), "Bygg och anläggning"),
        (("el- och energi", "el och energi", "vvs", "fastighet", "drift", "underhåll", "installation", "styr- och regler"), "Installation, drift, underhåll"),
        (("fordon", "transport", "sjöfart", "logistik", "flyg", "lokförar"), "Transport, distribution, lager"),
        (("yrkeslärar", "lärar", "förskollärar", "fritidshem", "fritidspedagog", "pedagog", "specialpedagog", "studie- och yrkesvägled"), "Pedagogik"),
        (("socionom", "socialt arbete", "social omsorg", "behandlingspedagog", "fritidsledar", "teologi", "präst", "diakon", "barn- och fritid", "barn och fritid"), "Yrken med social inriktning"),
        (("handel- och administration", "handel och administration", "försäljning", "marknadsför", "inköp", "mäklar", "butik"), "Försäljning, inköp, marknadsföring"),
        (("ekonom", "jurist", "juridik", "rättsvetenskap", "samhällsvetenskap", "beteendevetenskap", "personalvetar", "administration", "redovisning"), "Administration, ekonomi, juridik"),
        (("naturvetenskap", "biologi", "kemi", "fysik", "matematik", "geovetenskap", "miljövetenskap", "statistik"), "Naturvetenskap"),
        (("journalist", "media", "kommunikation", "design", "konst", "musik", "teater", "kultur", "humaniora", "språk", "bibliotek", "estetisk"), "Kultur, media, design"),
        (("lantbruk", "skogsbruk", "trädgård", "djur", "agronom", "jägmästar", "veterinär", "naturbruk"), "Naturbruk"),
        (("polis", "väktar", "skydd", "räddning", "brand", "säkerhet", "tull"), "Säkerhet och bevakning"),
        (("frisör", "hudterapeut", "skönhet"), "Kropp och skönhetsvård"),
        (("hantverk", "finsnickar", "florist", "skräddar"), "Hantverk"),
    ]
    matchade = []
    for ord_lista, omr in regler:
        if any(o in tl for o in ord_lista) and omr not in matchade:
            matchade.append(omr)
    if not matchade:
        return "Allmän utbildning / flera yrkesområden", ""
    return matchade[0], ", ".join(matchade[1:])


# ==============================================================================
# DEL 1: SCB YRKESREGISTRET (BAS) – ANSTÄLLDA DAGBEF PER SSYK-3 & KOMMUN (2020–2024/2025)
# ==============================================================================
def hamta_ssyk3_till_yrkesomrade():
    """Bygger nyckel 3-siffrig SSYK -> Platsbankens yrkesområde via JobTech Taxonomy GraphQL."""
    ssyk3_omr = {}
    gql = """
    query {
      concepts(type: "ssyk-level-4") {
        ssyk_code_2012
        broader(type: "occupation-field") {
          preferred_label
        }
      }
    }
    """
    try:
        r = session.get(TAXONOMY_GQL_URL, params={"query": gql}, timeout=25)
        if r.ok:
            raknare = defaultdict(lambda: defaultdict(int))
            for c in r.json().get("data", {}).get("concepts", []):
                k4 = str(c.get("ssyk_code_2012") or "").strip().zfill(4)
                br = c.get("broader") or []
                if len(k4) == 4 and k4.isdigit() and br:
                    omr = normalisera_yrkesomrade(br[0].get("preferred_label", ""))
                    raknare[k4[:3]][omr] += 1
            for k3, omr_dict in raknare.items():
                ssyk3_omr[k3] = max(omr_dict.items(), key=lambda x: x[1])[0]
    except Exception:
        pass
    return ssyk3_omr


def lista_scb_tabeller(start_sokvag, max_djup=2):
    ut = []

    def rek(u, d):
        if d > max_djup:
            return
        try:
            poster = scb_get(u)
        except Exception:
            return
        if not isinstance(poster, list):
            return
        for p in poster:
            pid, ptyp = p.get("id"), p.get("type")
            if not pid:
                continue
            ny_u = f"{u}/{pid}"
            if ptyp == "t":
                ut.append((ny_u, p.get("text", "")))
            elif ptyp == "l":
                rek(ny_u, d + 1)

    rek(f"{SCB_BASE_URL}/{start_sokvag}", 0)
    return ut


def hamta_anstallda_ssyk3_kommun():
    print("\n[1/3] Hämtar SCB Yrkesregistret (BAS) – Anställda (dagbefolkning) på 3-siffrig SSYK för era 25 enheter...", flush=True)
    if os.path.exists("data_anstallda_yrke_kommun.csv"):
        df_ex = pd.read_csv("data_anstallda_yrke_kommun.csv", sep=";", dtype={"ar": str, "kommun_kod": str, "ssyk3_kod": str})
        if len(df_ex) >= 10000:
            print(f"  ✔ Återanvänder redan skapad 'data_anstallda_yrke_kommun.csv' ({len(df_ex):,} rader, år {df_ex['ar'].min()}–{df_ex['ar'].max()}).", flush=True)
            return df_ex
    ssyk3_omr_map = hamta_ssyk3_till_yrkesomrade()

    # Sök i AM0208D (Regional yrkesstatistik på kommunnivå) och resten av AM0208
    kandidater = lista_scb_tabeller("START/AM/AM0208/AM0208D", max_djup=1)
    if not kandidater:
        kandidater = lista_scb_tabeller("START/AM/AM0208", max_djup=2)

    # Prioritera BAS-tabell med dagbefolkning på kommunnivå utan extra SNI/sektor-uppdelning (minst bortfall/sekretess)
    def prio_yreg(par):
        u, t = par
        tl = (os.path.basename(u) + " " + t).lower()
        ar_bas = 0 if "bas" in tl else 1
        ar_dag = 0 if ("dagbef" in tl or "arbetsplats" in tl) else 1
        enkelhet = sum(1 for w in ("näringsgren", "sni", "sektor", "ålder", "födelseregion") if w in tl)
        return (ar_bas, ar_dag, enkelhet, len(u))

    vald_tabell = None
    vald_meta = None
    for u, t in sorted(kandidater, key=prio_yreg):
        try:
            meta = scb_get(u)
        except Exception:
            continue
        vlist = meta.get("variables") or []
        reg_v = next((v for v in vlist if "0580" in (v.get("values") or [])), None)
        yrk_v = next((v for v in vlist if "yrke" in (v["code"] + " " + v.get("text", "")).lower() or "ssyk" in (v["code"] + " " + v.get("text", "")).lower()), None)
        tid_v = next((v for v in vlist if v["code"].lower() == "tid"), None)
        if not reg_v or not yrk_v or not tid_v:
            continue
        max_t = max(str(x) for x in tid_v.get("values") or [""])
        if max_t >= "2023":
            vald_tabell = (u, t)
            vald_meta = (meta, reg_v, yrk_v, tid_v)
            break

    if not vald_tabell:
        print("  ⚠️ Hittade ingen kommunal SSYK-3-tabell i SCB AM0208.", flush=True)
        return pd.DataFrame()

    url, titel = vald_tabell
    meta, reg_v, yrk_v, tid_v = vald_meta
    vlist = meta["variables"]
    print(f"  ✔ Valde SCB-tabell: {os.path.basename(url)} – '{titel}'", flush=True)

    reg_set = set(reg_v["values"])
    har_riket = "00" in reg_set
    har_lan05 = "05" in reg_set
    if har_riket:
        valda_reg = [r for r in (["00"] + (["05"] if har_lan05 else []) + sorted(ALLA_ENSKILDA_KOMMUNER.keys())) if r in reg_set]
    else:
        # Hämta samtliga 290 kommuner så vi kan summera Riket ('0000') och Län ('05') exakt!
        valda_reg = [r for r in reg_v["values"] if len(str(r)) == 4 and str(r).isdigit()]

    tider = sorted([str(x) for x in tid_v["values"] if str(x) >= "2020"])
    yrk_vals = yrk_v["values"]
    yrk_text_map = dict(zip(yrk_vals, yrk_v.get("valueTexts", yrk_vals)))

    # Hantera övriga variabler (t.ex. Kön, Sektor, SNI)
    extra_filter = {}
    extra_faktor = 1
    for v in vlist:
        if v in (reg_v, yrk_v, tid_v):
            continue
        vc = v["code"]
        if vc.lower() == "contentscode":
            extra_filter[vc] = [v["values"][0]]
            continue
        if v.get("elimination") is True:
            continue
        vals = v.get("values") or []
        vtexts = v.get("valueTexts") or vals
        tot_v = next(
            (val for val, txt in zip(vals, vtexts)
             if str(val).lower() in ("tot", "1+2", "samtl", "all", "00")
             or str(txt).lower() in ("totalt", "samtliga", "båda könen", "män och kvinnor")),
            None,
        )
        if tot_v is not None:
            extra_filter[vc] = [tot_v]
        else:
            extra_filter[vc] = vals
            extra_faktor *= len(vals)

    # Batcha per år så vi säkert ligger under SCB:s 150 000-cellsgräns
    celler_per_ar = len(valda_reg) * len(yrk_vals) * extra_faktor
    ar_per_batch = max(1, min(len(tider), 110000 // max(celler_per_ar, 1)))

    agg = defaultdict(int)
    for i in range(0, len(tider), ar_per_batch):
        bt = tider[i:i + ar_per_batch]
        # Om celler_per_ar > 110 000 (t.ex. 290 kommuner * 150 yrken * 2 kön = 87 000 -> ryms på 1 år; om större batchar vi regioner)
        reg_batch_storlek = max(25, 110000 // max(len(bt) * len(yrk_vals) * extra_faktor, 1))
        for r_i in range(0, len(valda_reg), reg_batch_storlek):
            b_reg = valda_reg[r_i:r_i + reg_batch_storlek]
            q = [
                {"code": reg_v["code"], "selection": {"filter": "item", "values": b_reg}},
                {"code": yrk_v["code"], "selection": {"filter": "item", "values": yrk_vals}},
                {"code": tid_v["code"], "selection": {"filter": "item", "values": bt}},
            ]
            for vc, uvals in extra_filter.items():
                q.append({"code": vc, "selection": {"filter": "item", "values": uvals}})

            svar = scb_post(url, {"query": q, "response": {"format": "json"}})
            dcols = [c["code"].lower() for c in svar["columns"] if c.get("type") != "c"]
            ir = dcols.index(reg_v["code"].lower())
            iy = dcols.index(yrk_v["code"].lower())
            it = dcols.index(tid_v["code"].lower())

            for rad in svar.get("data", []):
                v0 = rad["values"][0]
                if v0 in ("..", ".", "", None):
                    continue
                antal = int(round(float(v0)))
                rk = str(rad["key"][ir])
                yk = str(rad["key"][iy]).strip()
                ar_s = str(rad["key"][it])

                if rk == "00":
                    agg[("0000", ar_s, yk)] += antal
                elif rk == "05":
                    agg[("05", ar_s, yk)] += antal
                else:
                    if rk in ALLA_ENSKILDA_KOMMUNER:
                        agg[(rk, ar_s, yk)] += antal
                    if not har_lan05 and rk in OSTERGOTLAND_KOMMUNER:
                        agg[("05", ar_s, yk)] += antal
                    if not har_riket and len(rk) == 4:
                        agg[("0000", ar_s, yk)] += antal

    ut_rader = []
    for (enh, ar_s, yk), antal in agg.items():
        if enh not in MAL_ENHETER:
            continue
        ytxt = yrk_text_map.get(yk, yk)
        # Rensa bort ledande SSYK-kod ur texten om SCB skriver "251 Mjukvaru- och systemutvecklare"
        ytxt_ren = re.sub(r"^\d{3}\s+", "", str(ytxt)).strip()
        if yk.isdigit() and len(yk) == 3:
            omr = ssyk3_omr_map.get(yk, "Övrigt")
            kval = ssyk_till_kvalifikationsniva(yk)
        else:
            omr = "Okänt / ej yrkesbestämt"
            kval = "Okänd kvalifikationsnivå"

        ut_rader.append({
            "ar": ar_s,
            "kommun_kod": enh,
            "kommun_namn": MAL_ENHETER[enh],
            "yrkesomrade": omr,
            "ssyk3_kod": yk,
            "ssyk3_namn": ytxt_ren,
            "kvalifikationsniva": kval,
            "anstallda_dagbef": antal,
        })

    df_yr = pd.DataFrame(ut_rader).sort_values(["kommun_kod", "ar", "anstallda_dagbef"], ascending=[True, True, False]).reset_index(drop=True)
    df_yr.to_csv("data_anstallda_yrke_kommun.csv", sep=";", index=False, encoding="utf-8-sig")
    print(
        f"  ✔ Sparade 'data_anstallda_yrke_kommun.csv' ({len(df_yr):,} rader, år {df_yr['ar'].min()}–{df_yr['ar'].max()}).",
        flush=True,
    )
    return df_yr


# ==============================================================================
# DEL 2: SCB REGTOP 2025 -> VATTENFALLSKOMPONENTER (TAB_1C & TAB_1D) MOT 2040
# ==============================================================================
def _hitta_scb_regtop_urls():
    riket_url, lan_url = None, None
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


def _las_scb_flik(xls, flik_namn):
    df_top = xls.parse(flik_namn, header=None, nrows=15)
    header_rad = 4
    for r_i in range(len(df_top)):
        icke_tomma = [str(x).strip().lower() for x in df_top.iloc[r_i].values if pd.notna(x) and str(x).strip() != ""]
        if len(icke_tomma) < 4:
            continue  # Hoppa över titel- och underrubrikrader som bara har text i kolumn A!
        rad_txt = " ".join(icke_tomma)
        if "utbildnings" in rad_txt and any(w in rad_txt for w in ("region", "län", "examination", "näringsgren", "tillgång")):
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
    try:
        return float(s.replace(",", "."))
    except ValueError:
        return None


def hamta_scb_vattenfall_2040():
    print("\n[2/3] Extraherar vattenfallskomponenter 2023 -> 2040 (Tab_1a + Tab_1c + Tab_1d) för Riket & Östergötland...", flush=True)
    riket_url, lan_url = _hitta_scb_regtop_urls()
    rader = []

    # OBS: I Rikets Tab_1c anges värdena som "årligt genomsnitt" (17 år: 2024..2040), medan Länets Tab_1c anger totalt antal fram till 2040!
    # Vi sparar BÅDE orginalvärdena och normaliserar till totalt antal personer 2023->2040 så vattenfallet stämmer exakt mot Tillgång 2023 -> Tillgång 2040!
    for mal_enh, url in [("0000", riket_url), ("05", lan_url)]:
        b = session.get(url, timeout=90).content
        xls = pd.ExcelFile(io.BytesIO(b))

        df_1a = _las_scb_flik(xls, "Tab_1a")
        df_1c = _las_scb_flik(xls, "Tab_1c")
        df_1d = _las_scb_flik(xls, "Tab_1d")

        def filtrera_reg(df):
            rc = df.columns[0]
            ut = {}
            uk_col = next(c for c in df.columns if "utbildnings" in c.lower() and "text" not in c.lower())
            for _, row in df.iterrows():
                rk = str(row.get(rc, "")).strip().zfill(2)
                if (mal_enh == "0000" and rk in ("00", "0000")) or (mal_enh == "05" and rk == "05"):
                    uk = str(row.get(uk_col, "")).strip()
                    if uk and uk.lower() != "nan":
                        ut[uk] = row
            return ut

        m1a = filtrera_reg(df_1a)
        m1c = filtrera_reg(df_1c)
        m1d = filtrera_reg(df_1d)

        for ukod, r1a in m1a.items():
            uk_1a_col = next(c for c in df_1a.columns if "utbildnings" in c.lower() and "text" not in c.lower())
            utxt_col = next((c for c in df_1a.columns if "text" in c.lower() or ("utbildnings" in c.lower() and c != uk_1a_col)), df_1a.columns[3])
            utxt = str(r1a.get(utxt_col, "")).strip()
            prim_omr, _ = ratt_yrkesomrade_scb(ukod, utxt)

            def h_val(row_obj, df_cols, sok_ord):
                if row_obj is None:
                    return None
                kol = next((c for c in df_cols if all(w in c.lower() for w in sok_ord)), None)
                return _tolka_tal(row_obj.get(kol)) if kol else None

            t23 = h_val(r1a, df_1a.columns, ("tillgång", "2023"))
            e23 = h_val(r1a, df_1a.columns, ("efterfrågan", "2023"))
            t40 = h_val(r1a, df_1a.columns, ("tillgång", "2040"))
            e40 = h_val(r1a, df_1a.columns, ("efterfrågan", "2040"))
            bal = h_val(r1a, df_1a.columns, ("balanstal",))
            bed40_col = next((c for c in df_1a.columns if "2040" in c.lower() and "bedömning" in c.lower()), df_1a.columns[-1])
            bed40 = str(r1a.get(bed40_col, "")).strip() if pd.notna(r1a.get(bed40_col)) else ""

            r1c = m1c.get(ukod)
            exam = h_val(r1c, df_1c.columns, ("examination",))
            vidare = h_val(r1c, df_1c.columns, ("vidareutbildning",))
            flytt = h_val(r1c, df_1c.columns, ("flyttnetto",))  # Finns för län, None för Riket
            migr = h_val(r1c, df_1c.columns, ("migrationsnetto",))
            lamnar = h_val(r1c, df_1c.columns, ("lämnar",))

            # Kontrollera om Tab_1c i Riket är "årligt genomsnitt" (17 år: 2024-2040) -> skala till 17-årssumma om det behövs
            komp_sum = sum(x for x in (exam, vidare, flytt, migr, lamnar) if x is not None)
            faktisk_diff_t = (t40 - t23) if (t40 is not None and t23 is not None) else None
            faktor = 1.0
            if mal_enh == "0000" and faktisk_diff_t is not None and komp_sum != 0:
                if abs(komp_sum * 17 - faktisk_diff_t) < abs(komp_sum - faktisk_diff_t):
                    faktor = 17.0

            def skala_hel(v):
                return int(round(v * faktor)) if v is not None else 0

            exam_tot = skala_hel(exam)
            vidare_tot = skala_hel(vidare)
            flytt_tot = skala_hel(flytt)
            migr_tot = skala_hel(migr)
            lamnar_tot = skala_hel(lamnar)
            ovrig_just_t = int(round(faktisk_diff_t - (exam_tot + vidare_tot + flytt_tot + migr_tot + lamnar_tot))) if faktisk_diff_t is not None else 0

            r1d = m1d.get(ukod)
            sni_pct = h_val(r1d, df_1d.columns, ("näringsgren",))
            yrk_pct = h_val(r1d, df_1d.columns, ("yrke",))
            utbvax_pct = h_val(r1d, df_1d.columns, ("utbildningsväxling",))

            # Omräkna även efterfrågans procentkomponenter till antal personer (utifrån Efterfrågan 2023) för vattenfall
            sni_antal = int(round(e23 * (sni_pct / 100.0))) if (e23 and sni_pct is not None) else 0
            yrk_antal = int(round(e23 * (yrk_pct / 100.0))) if (e23 and yrk_pct is not None) else 0
            utbvax_antal = int(round(e23 * (utbvax_pct / 100.0))) if (e23 and utbvax_pct is not None) else 0
            faktisk_diff_e = int(round(e40 - e23)) if (e40 is not None and e23 is not None) else 0
            samspel_e = faktisk_diff_e - (sni_antal + yrk_antal + utbvax_antal)

            rader.append({
                "region_kod": mal_enh,
                "region_namn": MAL_ENHETER[mal_enh],
                "primart_yrkesomrade": prim_omr,
                "utbildningsgrupp_kod": ukod,
                "utbildningsgrupp_namn": utxt,
                "tillgang_2023": int(round(t23)) if t23 is not None else None,
                "tillgang_examination": exam_tot,
                "tillgang_inrikes_flyttnetto": flytt_tot,
                "tillgang_migrationsnetto": migr_tot,
                "tillgang_vidareutbildning": vidare_tot,
                "tillgang_lamnar_arbetskraften": lamnar_tot,
                "tillgang_ovrig_avrundning": ovrig_just_t,
                "tillgang_2040": int(round(t40)) if t40 is not None else None,
                "efterfragan_2023": int(round(e23)) if e23 is not None else None,
                "efterfragan_naringsgren_pct": round(sni_pct, 1) if sni_pct is not None else None,
                "efterfragan_yrkesstruktur_pct": round(yrk_pct, 1) if yrk_pct is not None else None,
                "efterfragan_utbildningsvaxling_pct": round(utbvax_pct, 1) if utbvax_pct is not None else None,
                "efterfragan_naringsgren_antal": sni_antal,
                "efterfragan_yrkesstruktur_antal": yrk_antal,
                "efterfragan_utbildningsvaxling_antal": utbvax_antal,
                "efterfragan_samspelseffekt_antal": samspel_e,
                "efterfragan_2040": int(round(e40)) if e40 is not None else None,
                "balanstal_2040_pct": round(bal, 1) if bal is not None else None,
                "bedomning_2040": bed40,
            })

    df_komp = pd.DataFrame(rader).sort_values(["region_kod", "primart_yrkesomrade", "balanstal_2040_pct"]).reset_index(drop=True)
    df_komp.to_csv("data_scb_komponenter_2040.csv", sep=";", index=False, encoding="utf-8-sig")
    print(f"  ✔ Sparade 'data_scb_komponenter_2040.csv' ({len(df_komp):,} rader).", flush=True)
    return df_komp


# ==============================================================================
# DEL 3: FÖRLÄNG INSKRIVNA ARBETSLÖSA MED SENASTE AF-MÅNADERNA (T.O.M. 2026-11)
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
    return bool(re.match(r"^0?5\b", st) or "östergötland" in st)


def uppdatera_arbetslosa_alla_manader():
    print("\n[3/3] Uppdaterar 'data_arbetslosa_yrkesomrade.csv' så samtliga publicerade AF-månader (t.o.m. 2026-11) finns med...", flush=True)
    hr = session.get(AF_TIDIGARE_STAT_URL, timeout=25)
    hr.raise_for_status()
    lankar = [
        requests.compat.urljoin("https://arbetsformedlingen.se", l)
        for l in re.findall(r'href=["\']([^"\']*web-arbetslosa-yrkesomrade[^"\']*\.xlsx)["\']', hr.text, re.I)
    ]
    fr = session.get(lankar[0], timeout=60)
    fr.raise_for_status()

    with zipfile.ZipFile(io.BytesIO(fr.content), "r") as zf:
        pcd_namn = next(n for n in zf.namelist() if "pivotCacheDefinition" in n and n.endswith(".xml"))
        pcr_namn = next(n for n in zf.namelist() if "pivotCacheRecords" in n and n.endswith(".xml"))
        root = ET.fromstring(zf.read(pcd_namn))
        ns_strip = lambda tag: tag.split("}", 1)[-1] if "}" in tag else tag

        fields, shared_items = [], []
        for cf in root.iter():
            if ns_strip(cf.tag) == "cacheField":
                fields.append(cf.attrib.get("name", "").strip().upper())
                s_list = []
                for child in cf:
                    if ns_strip(child.tag) == "sharedItems":
                        for it in child:
                            s_list.append("" if ns_strip(it.tag) == "m" else it.attrib.get("v", ""))
                shared_items.append(s_list)

        idx_per = fields.index("PERIOD")
        idx_omr = fields.index("YRKESOMRÅDE")
        idx_lan = fields.index("LÄN")
        idx_kom = fields.index("KOMMUN")
        idx_kva = fields.index("KVAR")
        ant_falt = len(fields)

        # Inget slutdatum-klipp här -> tar med även okt & nov 2026!
        per_map = []
        for p_str in shared_items[idx_per]:
            m = re.search(r"(20\d{2})[-M_/\s]?(0[1-9]|1[0-2])", str(p_str))
            per_map.append(f"{m.group(1)}-{m.group(2)}" if m else "")

        omr_map = [normalisera_yrkesomrade(o_str) for o_str in shared_items[idx_omr]]
        kom_map = [_tolka_kommun_kod_fran_pivot_item(k_str) for k_str in shared_items[idx_kom]]
        lan_is_05 = [_tolka_lan_05_fran_pivot_item(l_str) for l_str in shared_items[idx_lan]]

        agg = defaultdict(int)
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
                            agg[("0000", manad, omrade)] += kvar
                            l_i = int(segs[idx_lan + 1].split(b'"', 1)[0])
                            if l_i < len(lan_is_05) and lan_is_05[l_i]:
                                agg[("05", manad, omrade)] += kvar
                            k_i = int(segs[idx_kom + 1].split(b'"', 1)[0])
                            if k_i < len(kom_map) and kom_map[k_i]:
                                agg[(kom_map[k_i], manad, omrade)] += kvar
                            continue

                    taggar = CELL_TAG_RE.findall(body)
                    if len(taggar) != ant_falt:
                        continue
                    t_per, v_per = taggar[idx_per]
                    manad = per_map[int(v_per)] if t_per == b"x" else v_per.decode("utf-8", "ignore")[:7]
                    if not manad:
                        continue
                    t_kva, v_kva = taggar[idx_kva]
                    if t_kva == b"m" or not v_kva:
                        continue
                    kvar = int(v_kva) if v_kva.isdigit() else int(round(float(v_kva)))
                    if kvar == 0:
                        continue
                    t_omr, v_omr = taggar[idx_omr]
                    omrade = omr_map[int(v_omr)] if t_omr == b"x" else normalisera_yrkesomrade(v_omr.decode("utf-8", "ignore"))
                    agg[("0000", manad, omrade)] += kvar
                    t_lan, v_lan = taggar[idx_lan]
                    if (t_lan == b"x" and lan_is_05[int(v_lan)]) or (t_lan != b"m" and t_lan != b"x" and _tolka_lan_05_fran_pivot_item(v_lan.decode("utf-8", "ignore"))):
                        agg[("05", manad, omrade)] += kvar
                    t_kom, v_kom = taggar[idx_kom]
                    kkod = kom_map[int(v_kom)] if t_kom == b"x" else ("" if t_kom == b"m" else _tolka_kommun_kod_fran_pivot_item(v_kom.decode("utf-8", "ignore")))
                    if kkod:
                        agg[(kkod, manad, omrade)] += kvar

    alla_manader = sorted({m for (_, m, _) in agg.keys()})
    alla_omraden = sorted({o for (_, _, o) in agg.keys() if o != "Totalt"})
    ut_rader = []
    for enh, knamn in sorted(MAL_ENHETER.items()):
        for m in alla_manader:
            tot_m = 0
            for omr in alla_omraden:
                v = agg.get((enh, m, omr), 0)
                tot_m += v
                ut_rader.append({"kommun_kod": enh, "kommun_namn": knamn, "manad": m, "yrkesomrade": omr, "inskrivna_arbetslosa": v})
            ut_rader.append({"kommun_kod": enh, "kommun_namn": knamn, "manad": m, "yrkesomrade": "Totalt", "inskrivna_arbetslosa": tot_m})

    df_arb = pd.DataFrame(ut_rader).sort_values(["kommun_kod", "yrkesomrade", "manad"]).reset_index(drop=True)
    df_arb["r12_arbetslosa"] = (
        df_arb.groupby(["kommun_kod", "yrkesomrade"])["inskrivna_arbetslosa"]
        .transform(lambda s: s.rolling(12, min_periods=12).mean())
        .round(1)
    )
    df_arb.to_csv("data_arbetslosa_yrkesomrade.csv", sep=";", index=False, encoding="utf-8-sig")
    print(f"  ✔ Uppdaterade 'data_arbetslosa_yrkesomrade.csv' ({len(df_arb):,} rader, {alla_manader[0]}..{alla_manader[-1]}).", flush=True)
    return df_arb


def main():
    t0 = time.time()
    print("=== KOMPLETTERINGSSTEG: ANSTÄLLDA (SSYK-3 KOMMUN), VATTENFALL 2040 & AF T.O.M. SENASTE MÅNAD ===", flush=True)

    df_yr = hamta_anstallda_ssyk3_kommun()
    df_komp = hamta_scb_vattenfall_2040()
    df_arb = uppdatera_arbetslosa_alla_manader()

    print("\n=== KVALITETSKONTROLL ===")
    if not df_yr.empty:
        sen_ar = df_yr["ar"].max()
        lk_yr = df_yr[(df_yr["kommun_kod"] == "0580") & (df_yr["ar"] == sen_ar)]
        print(f"  1. SCB Yrkesregistret (BAS {sen_ar}) – Linköping dagbefolkning anställda totalt: {lk_yr['anstallda_dagbef'].sum():,} pers")
        print("     Topp 6 största SSYK-3-yrkesgrupperna i Linköping (" + sen_ar + "):")
        for _, r in lk_yr[lk_yr["ssyk3_kod"].str.isdigit()].head(6).iterrows():
            print(f"       • {r['ssyk3_kod']} {r['ssyk3_namn']} [{r['yrkesomrade']}]: {int(r['anstallda_dagbef']):,} anställda")

    if not df_komp.empty:
        og_c = df_komp[(df_komp["region_kod"] == "05") & (df_komp["utbildningsgrupp_namn"].str.contains("Civilingenjör", case=False, na=False))]
        if not og_c.empty:
            r = og_c.iloc[0]
            print(
                f"\n  2. Vattenfallskontroll Östergötland ({r['utbildningsgrupp_namn']}): "
                f"Tillgång 2023={r['tillgang_2023']:,} | +Exam={r['tillgang_examination']:+,} | "
                f"Flytt={r['tillgang_inrikes_flyttnetto']:+,} | Migr={r['tillgang_migrationsnetto']:+,} | "
                f"Vidareutb={r['tillgang_vidareutbildning']:+,} | Pension/avgång={r['tillgang_lamnar_arbetskraften']:+,} "
                f"-> Tillgång 2040={r['tillgang_2040']:,} (Efterfrågan 2040={r['efterfragan_2040']:,})"
            )

    if not df_arb.empty:
        sen_m = df_arb["manad"].max()
        lk_m = df_arb[(df_arb["kommun_kod"] == "0580") & (df_arb["manad"] == sen_m) & (df_arb["yrkesomrade"] == "Totalt")]
        print(f"\n  3. Inskrivna arbetslösa senaste AF-månad ({sen_m}): Linköping = {int(lk_m['inskrivna_arbetslosa'].iloc[0]):,} pers")

    filer = [f for f in ("data_anstallda_yrke_kommun.csv", "data_scb_komponenter_2040.csv", "data_arbetslosa_yrkesomrade.csv") if os.path.exists(f)]
    zip_namn = "steg4_komplettering_csv.zip"
    with zipfile.ZipFile(zip_namn, "w", zipfile.ZIP_DEFLATED) as zf:
        for fn in filer:
            zf.write(fn)

    print(f"\nKlart på {round(time.time() - t0, 1)} sek! Packade {len(filer)} filer i '{zip_namn}'.", flush=True)
    try:
        from google.colab import files
        files.download(zip_namn)
    except Exception:
        pass


if __name__ == "__main__":
    main()
