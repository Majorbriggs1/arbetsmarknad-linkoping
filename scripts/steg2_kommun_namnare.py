from collections import defaultdict, deque
import os
import re
import time
import pandas as pd
import requests

SCB_BASE_URL = "https://api.scb.se/OV0104/v1/doris/sv/ssd"
KOLADA_BASE_URL = "https://api.kolada.se/v2"

ALLA_AR = [str(y) for y in range(2016, 2027)]  # 2016..2026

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

ALDER_SPANN = (
    "totalt",
    "16_66",
    "16_65",
    "16_64",
    "20_66",
    "20_65",
    "20_64",
    "15_74",
)

session = requests.Session()
session.headers.update({"User-Agent": "LinkopingAnalys-KommunNamnare/2.1"})

# Håller SCB-anrop säkert under gränsen 10 anrop per 10 sekunder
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
            r = session.post(url, json=payload, timeout=60)
            if r.status_code == 429:
                time.sleep(4.0 * f)
                continue
            r.raise_for_status()
            return r.json()
        except Exception:
            if f == max_forsok:
                raise
            time.sleep(2.0 * f)


def lista_scb_tabeller(start_sokvag, max_djup=3):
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
            pid = p.get("id")
            ptyp = p.get("type")
            if not pid:
                continue
            ny_u = f"{u}/{pid}"
            if ptyp == "t":
                ut.append((ny_u, p.get("text", "")))
            elif ptyp == "l":
                rek(ny_u, d + 1)

    rek(f"{SCB_BASE_URL}/{start_sokvag}", 0)
    return ut


def valj_regioner_for_tabell(reg_v):
    reg_set = set(reg_v.get("values") or [])
    if "00" in reg_set:
        onskade = ["00"] + (["05"] if "05" in reg_set else []) + sorted(ALLA_ENSKILDA_KOMMUNER.keys())
        return [r for r in onskade if r in reg_set], True
    alla_komm = [r for r in (reg_v.get("values") or []) if len(str(r)) == 4 and str(r).isdigit()]
    return alla_komm, False


def hitta_totalkod_eller_summerbara(v):
    if v.get("elimination") is True:
        return None
    vals = v.get("values") or []
    vtexts = v.get("valueTexts") or vals
    for val, txt in zip(vals, vtexts):
        vl = str(val).strip().lower()
        tl = str(txt).strip().lower()
        if (
            vl in ("tot", "total", "totalt", "totsa", "1+2", "samtl", "all", "00", "0000", "a-u+us")
            or "+us" in vl
            or tl in ("totalt", "total", "samtliga", "båda könen", "alla", "samtliga åldrar", "samtliga näringsgrenar", "samtliga sektorer")
            or tl.startswith(("totalt ", "total ", "samtliga ", "a-u+us"))
        ):
            return [val]
    if 1 <= len(vals) <= 30:
        return vals
    return None


def valj_rena_ettarsaldrar(ald_v):
    """
    Väljer ENBART rena ettårsåldrar ('0', '1', ..., '99' samt öppna toppklassen '100+').
    Filtrerar bort alla kumulativa '+:'-grupper i SCB:s CKM-tabeller (t.ex. '16+', '18+',
    '20+', '21+', '65+', '80+') som annars orsakar flerfaldig dubbelräkning.
    """
    vals = ald_v.get("values") or []
    vtexts = ald_v.get("valueTexts") or vals

    rena_heltal = {}
    plus_koder = []

    for raw_a, raw_txt in zip(vals, vtexts):
        s = str(raw_a).strip()
        tl = str(raw_txt).strip().lower()
        # Uteslut direkt texter som beskriver öppna intervall ("och äldre", "-") för lägre åldrar
        if re.match(r"^\d+$", s):
            if "-" in tl or "äldre" in tl or "totalt" in tl or "samtliga" in tl:
                continue
            v = int(s)
            if 0 <= v <= 115 and v not in rena_heltal:
                rena_heltal[v] = raw_a
        elif re.match(r"^\d+\+$", s):
            v = int(s[:-1])
            plus_koder.append((v, raw_a))

    if len(rena_heltal) < 90:
        return []

    max_heltal = max(rena_heltal.keys())
    ut = [rena_heltal[k] for k in sorted(rena_heltal.keys())]

    # Lägg ENDAST till toppklassen som tar vid direkt ovanför högsta ettårsåldern (t.ex. '100+' efter '99')
    for v, raw_a in sorted(plus_koder):
        if v == max_heltal + 1 and v >= 95:
            ut.append(raw_a)
            break

    return ut


# ==============================================================================
# DEL 1: BEFOLKNING 2016–2025 (BefolkningNy + CKM-tabell för 2025)
# ==============================================================================
def las_bef_tabell(url, min_ar, max_ar, bef_ut):
    meta = scb_get(url)
    vlist = meta.get("variables") or []
    reg_v = next((v for v in vlist if v["code"].lower() == "region" or "0580" in (v.get("values") or [])), None)
    ald_v = next((v for v in vlist if v["code"].lower() in ("alder", "ålder")), None)
    tid_v = next((v for v in vlist if v["code"].lower() == "tid"), None)
    if not reg_v or not ald_v or not tid_v or "0580" not in set(reg_v.get("values") or []):
        return []

    ettars = valj_rena_ettarsaldrar(ald_v)
    if len(ettars) < 90:
        return []

    tot_ald = [
        val for val, txt in zip(ald_v["values"], ald_v.get("valueTexts", ald_v["values"]))
        if str(val).strip().lower() in ("tot", "total", "totalt", "totsa", "samtl")
        or "samtliga åldrar" in str(txt).lower()
        or str(txt).strip().lower() == "totalt"
    ][:1]

    tvals = [str(t) for t in tid_v["values"]]
    tider = sorted([t for t in tvals if re.match(r"^\d{4}$", t) and min_ar <= t <= max_ar])
    if not tider:
        tider = sorted([t for t in tvals if re.match(r"^\d{4}M12$", t) and min_ar <= t[:4] <= max_ar])
    if not tider:
        return []

    valda_reg, har_riket = valj_regioner_for_tabell(reg_v)

    bas_celler = len(valda_reg) * (len(ettars) + len(tot_ald))
    for v in vlist:
        if v not in (reg_v, ald_v, tid_v) and v["code"].lower() != "contentscode":
            urv = hitta_totalkod_eller_summerbara(v)
            if urv is not None:
                bas_celler *= len(urv)
    ar_per_batch = max(1, min(5, 110000 // max(bas_celler, 1)))

    off_tot = defaultdict(int)
    per_reg = defaultdict(lambda: {k: 0 for k in ALDER_SPANN})

    for i in range(0, len(tider), ar_per_batch):
        bt = tider[i:i + ar_per_batch]
        q = []
        for v in vlist:
            vc = v["code"]
            if v is reg_v:
                q.append({"code": vc, "selection": {"filter": "item", "values": valda_reg}})
            elif v is ald_v:
                q.append({"code": vc, "selection": {"filter": "item", "values": ettars + tot_ald}})
            elif v is tid_v:
                q.append({"code": vc, "selection": {"filter": "item", "values": bt}})
            elif vc.lower() == "contentscode":
                vald_c = v["values"][0]
                for val, txt in zip(v["values"], v.get("valueTexts", v["values"])):
                    tl = str(txt).lower()
                    if ("folkmängd" in tl or "antal" in tl) and "ökning" not in tl and "förändring" not in tl:
                        vald_c = val
                        break
                q.append({"code": vc, "selection": {"filter": "item", "values": [vald_c]}})
            else:
                urv = hitta_totalkod_eller_summerbara(v)
                if urv is not None:
                    q.append({"code": vc, "selection": {"filter": "item", "values": urv}})

        svar = scb_post(url, {"query": q, "response": {"format": "json"}})
        dcols = [c["code"].lower() for c in svar["columns"] if c.get("type") != "c"]
        ir = dcols.index(reg_v["code"].lower())
        ia = dcols.index(ald_v["code"].lower())
        it = dcols.index(tid_v["code"].lower())

        tot_ald_set = {str(x).strip().lower() for x in tot_ald}
        ettars_set = {str(x).strip() for x in ettars}

        for rad in svar.get("data", []):
            v0 = rad["values"][0]
            if v0 in ("..", ".", "", None):
                continue
            antal = int(round(float(v0)))
            rk = rad["key"][ir]
            ar_s = str(rad["key"][it])[:4]
            a_str = str(rad["key"][ia]).strip()

            if a_str.lower() in tot_ald_set:
                off_tot[(rk, ar_s)] += antal
                continue
            if a_str not in ettars_set:
                continue

            m_num = re.match(r"^(\d+)", a_str)
            if not m_num:
                continue
            alder = int(m_num.group(1))
            c = per_reg[(rk, ar_s)]
            c["totalt"] += antal
            if 16 <= alder <= 66:
                c["16_66"] += antal
            if 16 <= alder <= 65:
                c["16_65"] += antal
            if 16 <= alder <= 64:
                c["16_64"] += antal
            if 20 <= alder <= 66:
                c["20_66"] += antal
            if 20 <= alder <= 65:
                c["20_65"] += antal
            if 20 <= alder <= 64:
                c["20_64"] += antal
            if 15 <= alder <= 74:
                c["15_74"] += antal

    # Kontrollera att summan av ettårsåldrar stämmer med officiell total (inom 1 %, tar höjd för CKM-brus)
    ar_godkanda = []
    for a in sorted({ar2 for (_, ar2) in per_reg}):
        lk_ettar_sum = per_reg.get(("0580", a), {}).get("totalt", 0)
        lk_off = off_tot.get(("0580", a), lk_ettar_sum)
        lk_16_66 = per_reg.get(("0580", a), {}).get("16_66", 0)
        lk_20_64 = per_reg.get(("0580", a), {}).get("20_64", 0)

        if not (145000 <= lk_off <= 185000):
            continue
        # Hård spärr mot dubbelräkning i åldersgrupper!
        if abs(lk_ettar_sum - lk_off) > 1500:
            print(
                f"  ⚠️ Avvisade {os.path.basename(url)} för {a}: ettårssumma ({lk_ettar_sum:,}) != total ({lk_off:,})",
                flush=True,
            )
            continue
        if not (0.50 * lk_off <= lk_16_66 <= 0.75 * lk_off and lk_20_64 < lk_16_66 < lk_off):
            print(
                f"  ⚠️ Avvisade {os.path.basename(url)} för {a}: orimlig åldersandel (16-66={lk_16_66:,}, tot={lk_off:,})",
                flush=True,
            )
            continue

        for nyck, tv in off_tot.items():
            if nyck[1] == a and nyck in per_reg and tv > 0:
                per_reg[nyck]["totalt"] = tv

        for k in ALLA_ENSKILDA_KOMMUNER:
            if (k, a) in per_reg:
                bef_ut[(k, a)] = dict(per_reg[(k, a)])

        if ("05", a) in per_reg and per_reg[("05", a)]["totalt"] > 0:
            bef_ut[("05", a)] = dict(per_reg[("05", a)])
        else:
            bef_ut[("05", a)] = {
                sp: sum(per_reg[(k, a)][sp] for k in OSTERGOTLAND_KOMMUNER if (k, a) in per_reg)
                for sp in ALDER_SPANN
            }

        if har_riket and ("00", a) in per_reg:
            bef_ut[("0000", a)] = dict(per_reg[("00", a)])
        else:
            bef_ut[("0000", a)] = {
                sp: sum(v[sp] for (rk, ar2), v in per_reg.items() if ar2 == a and len(str(rk)) == 4)
                for sp in ALDER_SPANN
            }
        ar_godkanda.append(a)

    return ar_godkanda


def hamta_befolkning_2016_2025():
    bef = {}
    try:
        ar_ny = las_bef_tabell(f"{SCB_BASE_URL}/START/BE/BE0101/BE0101A/BefolkningNy", "2016", "2025", bef)
        if ar_ny:
            print(f"  ✔ Befolkning hämtad från BefolkningNy: {ar_ny[0]}–{ar_ny[-1]}", flush=True)
    except Exception as e:
        print(f"  ℹ️ Kunde ej läsa BefolkningNy direkt ({e}), söker i BE0101A...", flush=True)

    if ("0580", "2025") not in bef:
        kandidater = lista_scb_tabeller("START/BE/BE0101/BE0101A", max_djup=1)
        if not kandidater:
            kandidater = lista_scb_tabeller("START/BE/BE0101", max_djup=2)

        def bef_prio(par):
            bn = os.path.basename(par[0]).lower()
            if bn == "folkmangddecckm":
                return 0
            if bn == "befolkningckm":
                return 1
            if "ckm" in bn and "manad" not in bn:
                return 2
            if "manad" in bn and "ckm" in bn:
                return 3
            return 4

        for url, _ in sorted(kandidater, key=bef_prio):
            if url.endswith("/BefolkningNy"):
                continue
            try:
                ar_25 = las_bef_tabell(url, "2025", "2025", bef)
                if "2025" in ar_25 and ("0580", "2025") in bef:
                    lk = bef[("0580", "2025")]
                    print(
                        f"  ✔ Befolkning 2025 hämtad från {os.path.basename(url)}: "
                        f"Linköping totalt={lk['totalt']:,} | 16–66 år={lk['16_66']:,} | 20–64 år={lk['20_64']:,}",
                        flush=True,
                    )
                    break
            except Exception:
                continue

    if ("0580", "2025") not in bef:
        print("  ⚠️ OBS: Hittade inte 2025 års befolkning i SCB BE0101 – rullar 2024 vidare.", flush=True)

    return bef


# ==============================================================================
# DEL 2: SYSSELSATTA (DAGBEFOLKNING & NATTBEFOLKNING) 2016–2025
# ==============================================================================
def _matcha_indikator(vals, vtexts, mal_ord, exkl_ord):
    forbjudna = (
        "procent", "andel", "%", "arbetslösa", "utanför",
        "netto", "inpendl", "utpendl", "bor och arbetar"
    ) + tuple(exkl_ord)
    for ord_ in mal_ord:
        for val, txt in zip(vals, vtexts):
            tl = str(txt).lower()
            if any(b in tl for b in forbjudna):
                continue
            if ord_ in tl:
                return val, txt
    return None, None


def kor_generellt_syss_uttag(url, titel, roll, min_ar, max_ar):
    try:
        meta = scb_get(url)
    except Exception:
        return None

    vlist = meta.get("variables") or []
    reg_v = next((v for v in vlist if v["code"].lower() == "region" or "0580" in (v.get("values") or [])), None)
    tid_v = next((v for v in vlist if v["code"].lower() == "tid"), None)
    if not reg_v or not tid_v or "0580" not in set(reg_v.get("values") or []):
        return None

    tvals = [str(t) for t in tid_v.get("values") or []]
    tider = sorted([t for t in tvals if re.match(r"^\d{4}$", t) and min_ar <= t <= max_ar])
    if not tider:
        return None

    if roll == "dag":
        mal_ord = ("dagbefolkning", "arbetsställe")
        exkl_ord = ("nattbefolkning", "bostad")
        min_lkpg, max_lkpg = (82000, 112000) if max_ar <= "2019" else (89000, 112000)
    else:
        mal_ord = ("nattbefolkning", "bostad", "antal sysselsatta", "förvärvsarbetande", "sysselsatta")
        exkl_ord = ("dagbefolkning", "arbetsställe")
        min_lkpg, max_lkpg = (72000, 91000) if max_ar <= "2019" else (78000, 92000)

    titel_hel = (os.path.basename(url) + " " + titel + " " + meta.get("title", "")).lower()
    bn_low = os.path.basename(url).lower()

    hittad_indikator = False
    if roll == "dag" and (bn_low.startswith("dag") or "dagbefolkning" in titel_hel or "arbetsställe" in titel_hel):
        if "nattbefolkning" not in titel_hel and "pend" not in bn_low:
            hittad_indikator = True
    if roll == "natt" and (bn_low.startswith("natt") or "nattbefolkning" in titel_hel):
        if "dagbefolkning" not in titel_hel and "pend" not in bn_low:
            hittad_indikator = True

    valda_reg, har_riket = valj_regioner_for_tabell(reg_v)

    fasta_val = {}
    cell_faktor = len(valda_reg)

    for v in vlist:
        vc = v["code"]
        vlow = vc.lower()
        vals = v.get("values") or []
        vtexts = v.get("valueTexts") or vals

        if v in (reg_v, tid_v):
            continue

        if vlow == "contentscode":
            vald_c, _ = _matcha_indikator(vals, vtexts, mal_ord, exkl_ord)
            if vald_c:
                hittad_indikator = True
                fasta_val[vc] = [vald_c]
                continue
            if hittad_indikator:
                forbjudna = ("procent", "andel", "%", "arbetslösa", "utanför", "netto", "inpendl", "utpendl", "bor och arbetar") + exkl_ord
                for val, txt in zip(vals, vtexts):
                    if not any(b in str(txt).lower() for b in forbjudna):
                        fasta_val[vc] = [val]
                        break
                if vc in fasta_val:
                    continue
            return None

        if vlow in ("alder", "ålder"):
            vald_a = None
            for pref in ("15-74", "16-74", "16+", "16-66", "16-65", "16-64", "20-65", "20-64"):
                for val, txt in zip(vals, vtexts):
                    if str(val).lower().startswith(pref) or str(txt).lower().startswith(pref):
                        vald_a = val
                        break
                if vald_a:
                    break
            if not vald_a:
                urv = hitta_totalkod_eller_summerbara(v)
                if urv is None:
                    continue
                if len(urv) == 1:
                    vald_a = urv[0]
            if not vald_a:
                return None
            fasta_val[vc] = [vald_a]
            continue

        kat_kod, _ = _matcha_indikator(vals, vtexts, mal_ord, exkl_ord + ("ej ", "icke"))
        if kat_kod is not None:
            hittad_indikator = True
            fasta_val[vc] = [kat_kod]
            continue

        urv = hitta_totalkod_eller_summerbara(v)
        if urv is None:
            if v.get("elimination") is True:
                continue
            return None
        fasta_val[vc] = urv
        cell_faktor *= len(urv)

    if not hittad_indikator:
        return None

    ar_per_batch = max(1, min(4, 110000 // max(cell_faktor, 1)))
    if cell_faktor > 120000:
        return None

    per_reg_ar = defaultdict(float)
    for i in range(0, len(tider), ar_per_batch):
        bt = tider[i:i + ar_per_batch]
        q = [
            {"code": reg_v["code"], "selection": {"filter": "item", "values": valda_reg}},
            {"code": tid_v["code"], "selection": {"filter": "item", "values": bt}},
        ]
        for vc, urv in fasta_val.items():
            q.append({"code": vc, "selection": {"filter": "item", "values": urv}})

        try:
            svar = scb_post(url, {"query": q, "response": {"format": "json"}})
        except Exception:
            return None

        dcols = [c["code"].lower() for c in svar.get("columns", []) if c.get("type") != "c"]
        if reg_v["code"].lower() not in dcols or tid_v["code"].lower() not in dcols:
            return None
        ir = dcols.index(reg_v["code"].lower())
        it = dcols.index(tid_v["code"].lower())

        for rad in svar.get("data", []):
            v0 = rad["values"][0]
            if v0 not in ("..", ".", "", None):
                per_reg_ar[(rad["key"][ir], str(rad["key"][it]))] += float(v0)

    if not per_reg_ar:
        return None

    ut = {}
    ar_i_svar = sorted({ar2 for (_, ar2) in per_reg_ar})
    for a in ar_i_svar:
        for k in ALLA_ENSKILDA_KOMMUNER:
            if (k, a) in per_reg_ar:
                ut[(k, a)] = int(round(per_reg_ar[(k, a)]))

        if ("05", a) in per_reg_ar and per_reg_ar[("05", a)] > 0:
            ut[("05", a)] = int(round(per_reg_ar[("05", a)]))
        else:
            ostg = sum(int(round(per_reg_ar.get((k, a), 0))) for k in OSTERGOTLAND_KOMMUNER)
            if ostg > 0:
                ut[("05", a)] = ostg

        if har_riket and ("00", a) in per_reg_ar:
            ut[("0000", a)] = int(round(per_reg_ar[("00", a)]))
        elif not har_riket:
            rik = sum(int(round(v)) for (rk, ar2), v in per_reg_ar.items() if ar2 == a and len(str(rk)) == 4)
            if rik > 0:
                ut[("0000", a)] = rik

    lk_par = sorted((a, v) for (e, a), v in ut.items() if e == "0580")
    if not lk_par:
        return None
    senaste_lk = lk_par[-1][1]
    if not (min_lkpg <= senaste_lk <= max_lkpg):
        return None

    return ut, f"{os.path.basename(url)} ({ar_i_svar[0]}–{ar_i_svar[-1]}, Linköping {lk_par[-1][0]}={senaste_lk:,})"


def komplettera_fran_kolada(roll, saknade_ar):
    if not saknade_ar:
        return {}
    ut = {}
    sokord_lista = ["dagbefolkning", "arbetsplats"] if roll == "dag" else ["nattbefolkning", "sysselsatta"]
    exkl = ("nattbef", "andel", "%", "procent", "förändring", "inpendl", "utpendl") if roll == "dag" else (
        "dagbef", "andel", "%", "procent", "förändring", "inpendl", "utpendl"
    )
    min_lk, max_lk = (83000, 112000) if roll == "dag" else (72000, 92000)

    muni_str = ",".join(sorted(ALLA_ENSKILDA_KOMMUNER.keys()) + ["0005", "0000"])
    ar_str = ",".join(sorted(saknade_ar))

    for sokord in sokord_lista:
        if ut:
            break
        try:
            r = session.get(f"{KOLADA_BASE_URL}/kpi", params={"title": sokord}, timeout=20)
            if not r.ok:
                continue
            for kpi in r.json().get("values", []):
                titel = (kpi.get("title") or "").lower()
                if any(b in titel for b in exkl):
                    continue
                kid = kpi["id"]
                dr = session.get(f"{KOLADA_BASE_URL}/data/kpi/{kid}/municipality/{muni_str}/year/{ar_str}", timeout=30)
                if not dr.ok:
                    continue
                temp = {}
                for post in dr.json().get("values", []):
                    mk = post.get("municipality")
                    enh = "05" if mk == "0005" else mk
                    ar_s = str(post.get("period"))
                    for gv in post.get("values", []):
                        if gv.get("gender") == "T" and gv.get("value") is not None:
                            temp[(enh, ar_s)] = int(round(float(gv["value"])))

                lk_test = sorted((a, v) for (e, a), v in temp.items() if e == "0580")
                if lk_test and (min_lk <= lk_test[-1][1] <= max_lk):
                    for a in {ar2 for (_, ar2) in temp}:
                        if ("05", a) not in temp:
                            s_ostg = sum(temp.get((k, a), 0) for k in OSTERGOTLAND_KOMMUNER)
                            if s_ostg > 0:
                                temp[("05", a)] = s_ostg
                    ut.update(temp)
                    ar_f = sorted({ar2 for (_, ar2) in temp})
                    print(
                        f"  ✔ Kompletterade {sokord} via Kolada {kid} ({ar_f[0]}–{ar_f[-1]}, "
                        f"Linköping {lk_test[-1][0]}={lk_test[-1][1]:,})",
                        flush=True,
                    )
                    break
        except Exception:
            pass
    return ut


def hamta_sysselsatta_2016_2025():
    dag_ut, natt_ut = {}, {}

    direkt_bas_kandidater = [
        (f"{SCB_BASE_URL}/START/AM/AM0210/AM0210F/ArRegArbStDoN", "Sysselsatta efter arbetsställe och bostad (BAS)"),
    ]
    bas_tabeller = direkt_bas_kandidater + [
        t for t in lista_scb_tabeller("START/AM/AM0210", max_djup=3)
        if not t[0].endswith("/ArRegArbStDoN")
    ]

    def tab_prio(par):
        u, t = par
        bn = os.path.basename(u).lower()
        tl = (bn + " " + t.lower())
        if "arregarbstdon" in bn:
            return (-1, len(u))
        if bn.startswith(("dag", "natt", "arbstatusar")):
            return (0, len(u))
        straff = sum(1 for w in ("utbildning", "födelseland", "inrikes", "utrikes", "yrke", "månad") if w in tl)
        return (1 + straff, len(u))

    bas_sorterade = sorted(bas_tabeller, key=tab_prio)

    for roll, mal_dict, etikett in [
        ("dag", dag_ut, "Dagbefolkning 2020–2025 (SCB BAS)"),
        ("natt", natt_ut, "Sysselsatta bosatta 2020–2025 (SCB BAS)"),
    ]:
        for u, t in bas_sorterade:
            if "pend" in os.path.basename(u).lower():
                continue
            träff = kor_generellt_syss_uttag(u, t, roll, "2020", "2025")
            if träff:
                res, info = träff
                mal_dict.update(res)
                print(f"  ✔ {etikett}: {info}", flush=True)
                break

    rams_sorterade = sorted(lista_scb_tabeller("START/AM/AM0207", max_djup=3), key=tab_prio)
    for roll, mal_dict, etikett in [
        ("dag", dag_ut, "Dagbefolkning 2016–2019 (SCB RAMS)"),
        ("natt", natt_ut, "Sysselsatta bosatta 2016–2019 (SCB RAMS)"),
    ]:
        for u, t in rams_sorterade:
            if "pend" in os.path.basename(u).lower():
                continue
            saknade_16_19 = [a for a in ("2016", "2017", "2018", "2019") if ("0580", a) not in mal_dict]
            if not saknade_16_19:
                break
            träff = kor_generellt_syss_uttag(u, t, roll, min(saknade_16_19), max(saknade_16_19))
            if träff:
                res, info = träff
                nya = [nyck for nyck in res if nyck not in mal_dict]
                if nya:
                    for nyck in nya:
                        mal_dict[nyck] = res[nyck]
                    print(f"  ✔ {etikett}: {info}", flush=True)

    onskade_hist_ar = [str(y) for y in range(2016, 2026)]
    saknade_dag = [a for a in onskade_hist_ar if ("0580", a) not in dag_ut]
    if saknade_dag:
        for nyck, val in komplettera_fran_kolada("dag", saknade_dag).items():
            if nyck not in dag_ut:
                dag_ut[nyck] = val

    saknade_natt = [a for a in onskade_hist_ar if ("0580", a) not in natt_ut]
    if saknade_natt:
        for nyck, val in komplettera_fran_kolada("natt", saknade_natt).items():
            if nyck not in natt_ut:
                natt_ut[nyck] = val

    return natt_ut, dag_ut


def fyll_ar_med_kalla(serie, enh):
    tillg = sorted((a, v) for (e, a), v in serie.items() if e == enh and v and v > 0)
    if not tillg:
        return {a: None for a in ALLA_AR}, {a: "" for a in ALLA_AR}
    vmap = dict(tillg)
    ut_v, ut_k = {}, {}
    for a in ALLA_AR:
        if a in vmap:
            ut_v[a], ut_k[a] = vmap[a], a
        else:
            tidigare = [x for x in vmap if x < a]
            ref = max(tidigare) if tidigare else min(vmap)
            ut_v[a], ut_k[a] = vmap[ref], ref
    return ut_v, ut_k


def main():
    t0 = time.time()
    print("=== STEG 2 (FIXAD ÅLDERSFILTRERING 2025): KOMMUNNÄMNARE 2016–2026 ===\n", flush=True)

    print("[1/2] Hämtar befolkning (2016–2025) från SCB...", flush=True)
    bef_all = hamta_befolkning_2016_2025()

    print("\n[2/2] Hämtar dag- och nattbefolkning (2016–2025) från SCB BAS/RAMS (+ Kolada vid behov)...", flush=True)
    natt_all, dag_all = hamta_sysselsatta_2016_2025()

    sp_serier = {sp: {k: v[sp] for k, v in bef_all.items()} for sp in ALDER_SPANN}
    rader = []
    for enh, knamn in sorted(MAL_ENHETER.items()):
        f_bef = {}
        bef_k = None
        for sp in ALDER_SPANN:
            vals, kl = fyll_ar_med_kalla(sp_serier[sp], enh)
            f_bef[sp] = vals
            if sp == "totalt":
                bef_k = kl
        nv, nk = fyll_ar_med_kalla(natt_all, enh)
        dv, dk = fyll_ar_med_kalla(dag_all, enh)

        for a in ALLA_AR:
            af_steg = f_bef["16_64"][a] if a <= "2022" else (f_bef["16_65"][a] if a <= "2025" else f_bef["16_66"][a])
            natt_num = nv[a]
            dag_num = dv[a]
            pendl = (dag_num - natt_num) if (dag_num is not None and natt_num is not None) else None

            rader.append({
                "ar": a,
                "kommun_kod": enh,
                "kommun_namn": knamn,
                "befolkning_totalt": f_bef["totalt"][a],
                "befolkning_16_66": f_bef["16_66"][a],
                "befolkning_16_65": f_bef["16_65"][a],
                "befolkning_16_64": f_bef["16_64"][a],
                "befolkning_20_66": f_bef["20_66"][a],
                "befolkning_20_65": f_bef["20_65"][a],
                "befolkning_20_64": f_bef["20_64"][a],
                "befolkning_15_74": f_bef["15_74"][a],
                "befolkning_af_trappsteg": af_steg,
                "sysselsatta_bosatta_nattbef": natt_num,
                "sysselsatta_arbetsplats_dagbef": dag_num,
                "pendlingsnetto": pendl,
                "kalla_bef_ar": bef_k[a],
                "kalla_nattbef_ar": nk[a],
                "kalla_dagbef_ar": dk[a],
            })

    df_n = pd.DataFrame(rader).sort_values(["kommun_kod", "ar"]).reset_index(drop=True)

    # Slutlig säkerhetsspärr på hela tabellen innan filen sparas
    fel_rader = df_n[df_n["befolkning_16_66"] >= df_n["befolkning_totalt"]]
    if not fel_rader.empty:
        raise RuntimeError(f"Säkerhetsspärr utlöst: {len(fel_rader)} rader har 16-66 >= totalbefolkning!")

    ut_fil = "data_kommun_namnare.csv"
    df_n.to_csv(ut_fil, sep=";", index=False, encoding="utf-8-sig")

    print(f"\n  ✔ Sparade '{ut_fil}' ({len(df_n):,} rader – samtliga ålderskontroller godkända).", flush=True)

    print("\n=== KONTROLL 1: LINKÖPING ÅR FÖR ÅR (2018–2026) ===")
    lk_df = df_n[(df_n["kommun_kod"] == "0580") & (df_n["ar"] >= "2018")][
        [
            "ar",
            "befolkning_totalt",
            "befolkning_16_66",
            "befolkning_20_64",
            "sysselsatta_bosatta_nattbef",
            "sysselsatta_arbetsplats_dagbef",
            "pendlingsnetto",
            "kalla_bef_ar",
            "kalla_dagbef_ar",
        ]
    ]
    print(lk_df.to_string(index=False))

    print("\n=== KONTROLL 2: JÄMFÖRELSE 2025/2026 FÖR UTVALDA ENHETER ===")
    jamf_enh = ["0580", "0581", "0562", "05", "0180", "0000"]
    jamf_df = df_n[(df_n["ar"] == "2026") & (df_n["kommun_kod"].isin(jamf_enh))][
        [
            "kommun_kod",
            "kommun_namn",
            "befolkning_totalt",
            "befolkning_16_66",
            "befolkning_20_64",
            "sysselsatta_bosatta_nattbef",
            "sysselsatta_arbetsplats_dagbef",
            "pendlingsnetto",
            "kalla_bef_ar",
        ]
    ]
    print(jamf_df.to_string(index=False))

    print(f"\nKlart på {round(time.time() - t0, 1)} sek! Laddar ner '{ut_fil}'...", flush=True)
    print("TIPS: Om nedladdningen inte startar automatiskt, högerklicka på 'data_kommun_namnare.csv' i filpanelen till vänster och välj 'Ladda ned'.", flush=True)
    try:
        from google.colab import files
        files.download(ut_fil)
    except Exception:
        pass


if __name__ == "__main__":
    main()
