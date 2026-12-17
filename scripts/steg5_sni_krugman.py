from collections import defaultdict, deque
import os
import re
import time
import zipfile
import pandas as pd
import requests

SCB_BASE_URL = "https://api.scb.se/OV0104/v1/doris/sv/ssd"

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

session = requests.Session()
session.headers.update({"User-Agent": "LinkopingAnalys-Steg5SniKrugman/1.0"})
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


def mappning_exakt_sni_klass(sni_kod, sni_txt):
    """Mappar SCB:s exakta SNI-koder/klasser (A, B+C, D+E, F, G, H, I, J, K, L, M+N, O, P, Q, R+S+T+U, US)
    till exakt samma branschkategorier som tabellen, och hoppar över A-U+US Total."""
    kod_s = str(sni_kod or "").strip().upper()
    txt_s = str(sni_txt or "").strip()
    tl = f"{kod_s} {txt_s.lower()}"

    # Hoppa över totalraden (t.ex. A-U+US Total eller Totalt)
    if "total" in tl or kod_s.startswith("A-U"):
        return None

    # Uppgift saknas (US)
    if kod_s == "US" or "uppgift saknas" in tl:
        return "Uppgift saknas"

    # A företag inom jordbruk, skogsbruk och fiske
    if kod_s == "A" or "jordbruk, skogsbruk och fiske" in tl:
        return "Jordbruk, skogsbruk och fiske"

    # B+C tillverkningsindustri; gruvor och mineralutvinningsindustri
    if "B+C" in kod_s or "tillverkningsindustri" in tl or "mineralutvinningsindustri" in tl:
        return "Tillverkning och utvinning"

    # D+E företag inom energi och miljö
    if "D+E" in kod_s or "energi och miljö" in tl:
        return "Energi och miljö"

    # F byggindustri
    if kod_s == "F" or "byggindustri" in tl:
        return "Byggverksamhet"

    # G handel; serviceverkstäder för motorfordon och motorcyklar
    if kod_s == "G" or "serviceverkstäder för motorfordon" in tl or tl.startswith("g "):
        return "Handel"

    # H transport- och magasineringsföretag
    if kod_s == "H" or "transport- och magasineringsföretag" in tl:
        return "Transport"

    # I hotell och restauranger
    if kod_s == "I" or "hotell och restauranger" in tl:
        return "Hotell och restauranger"

    # J informations- och kommunikationsföretag
    if kod_s == "J" or "informations- och kommunikationsföretag" in tl:
        return "Information och kommunikation"

    # K kreditinstitut och försäkringsbolag m.m.
    if kod_s == "K" or "kreditinstitut och försäkringsbolag" in tl:
        return "Kreditinstitut och försäkringsbolag"

    # L fastighetsbolag och fastighetsförvaltare
    if kod_s == "L" or "fastighetsbolag och fastighetsförvaltare" in tl:
        return "Fastighet"

    # M+N företag inom juridik, ekonomi, vetenskap och teknik; företag inom uthyrning...
    if "M+N" in kod_s or "juridik, ekonomi, vetenskap och teknik" in tl:
        return "Företagstjänster"

    # O civila myndigheter och försvaret
    if kod_s == "O" or "civila myndigheter och försvaret" in tl:
        return "Offentlig förvaltning"

    # P utbildningsväsendet
    if kod_s == "P" or "utbildningsväsendet" in tl:
        return "Utbildning"

    # Q enheter för vård och omsorg, socialtjänst
    if kod_s == "Q" or "enheter för vård och omsorg" in tl:
        return "Vård och omsorg"

    # R+S+T+U enheter för kultur, nöje och fritid; andra serviceföretag m.m.
    if "R+S+T+U" in kod_s or "kultur, nöje och fritid" in tl:
        return "Personliga och kulturella tjänster"

    return None


def hamta_sni_dagbef_kommun():
    print("\nHämtar SCB BAS årsdata (sysselsatta dagbefolkning, SNI) för 2020–2025...", flush=True)

    kandidater = lista_scb_tabeller("START/AM", max_djup=4)

    def prio_ars_sni(par):
        u, t = par
        tl = (os.path.basename(u) + " " + t).lower()
        # Undvik kvartalstabeller (som ZArbStDoNKvN), matchningstabeller, yrkestabeller och RAMS
        ar_kvartal = 80 if ("kvartal" in tl or "kv" in os.path.basename(u).lower()) else 0
        ar_rams = 50 if ("rams" in tl or "dagsni" in tl) else 0
        ar_ovrig = 40 if any(bad in tl for bad in ("jobbflöden", "matchnings", "yrke", "ssyk")) else 0
        # Prioritera tabeller med "näringsgren" och "dagbef" / "arbetsställe" / "sysselsatta"
        ar_sni = 0 if ("näringsgren" in tl and ("dagbef" in tl or "arbetsställe" in tl or "sysselsatta" in tl)) else 5
        ar_slutlig = 0 if "preliminär" not in tl else 1
        return (ar_kvartal + ar_rams + ar_ovrig + ar_sni + ar_slutlig, len(u))

    vald_tabell = None
    vald_meta = None
    for u, t in sorted(kandidater, key=prio_ars_sni):
        try:
            meta = scb_get(u)
        except Exception:
            continue
        vlist = meta.get("variables") or []
        reg_v = next((v for v in vlist if "0580" in (v.get("values") or [])), None)
        sni_v = next((v for v in vlist if any(w in (v["code"] + " " + v.get("text", "")).lower() for w in ("sni", "näringsgren", "bransch"))), None)
        tid_v = next((v for v in vlist if v["code"].lower() == "tid"), None)
        if not reg_v or not sni_v or not tid_v:
            continue

        ars_tider = sorted([str(x) for x in (tid_v.get("values") or []) if str(x).isdigit() and len(str(x)) == 4 and str(x) >= "2020"])
        if ars_tider:
            vald_tabell = (u, t)
            vald_meta = (meta, reg_v, sni_v, tid_v, ars_tider)
            break

    if not vald_tabell:
        print("  ⚠️ Hittade ingen årsvis SNI-tabell med region och näringsgren i SCB AM.", flush=True)
        return pd.DataFrame(columns=["ar", "kommun_kod", "kommun_namn", "sni_bransch", "sysselsatta_dagbef"])

    url, titel = vald_tabell
    meta, reg_v, sni_v, tid_v, tider = vald_meta
    vlist = meta["variables"]
    print(f"  ✔ Valde SCB-tabell (årsdata): {os.path.basename(url)} – '{titel}'", flush=True)

    reg_set = set(reg_v["values"])
    har_riket = "00" in reg_set
    har_lan05 = "05" in reg_set
    if har_riket:
        valda_reg = [r for r in (["00"] + (["05"] if har_lan05 else []) + sorted(ALLA_ENSKILDA_KOMMUNER.keys())) if r in reg_set]
    else:
        valda_reg = [r for r in reg_v["values"] if len(str(r)) == 4 and str(r).isdigit()]

    sni_vals = sni_v["values"]
    sni_text_map = dict(zip(sni_vals, sni_v.get("valueTexts", sni_vals)))

    # Filtrera bort total-värden i SNI-variabeln redan i frågan så vi inte hämtar "A-U+US Total"
    sni_query_vals = [
        sv for sv in sni_vals
        if "total" not in str(sv).lower()
        and "total" not in str(sni_text_map.get(sv, "")).lower()
        and not str(sv).upper().startswith("A-U")
    ] or sni_vals

    extra_filter = {}
    extra_faktor = 1
    for v in vlist:
        if v in (reg_v, sni_v, tid_v):
            continue
        vc = v["code"]
        if vc.lower() == "contentscode":
            vtexts_c = v.get("valueTexts") or v["values"]
            dag_idx = next(
                (i for i, tx in enumerate(vtexts_c)
                 if "arbetsställe" in str(tx).lower() or "dagbef" in str(tx).lower() or "sysselsatta" in str(tx).lower()),
                0
            )
            extra_filter[vc] = [v["values"][dag_idx]]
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

    agg = defaultdict(int)
    for ar_s in tider:
        reg_batch_storlek = max(25, 110000 // max(len(sni_query_vals) * extra_faktor, 1))
        for r_i in range(0, len(valda_reg), reg_batch_storlek):
            b_reg = valda_reg[r_i:r_i + reg_batch_storlek]
            q = [
                {"code": reg_v["code"], "selection": {"filter": "item", "values": b_reg}},
                {"code": sni_v["code"], "selection": {"filter": "item", "values": sni_query_vals}},
                {"code": tid_v["code"], "selection": {"filter": "item", "values": [ar_s]}},
            ]
            for vc, uvals in extra_filter.items():
                q.append({"code": vc, "selection": {"filter": "item", "values": uvals}})

            svar = scb_post(url, {"query": q, "response": {"format": "json"}})
            dcols = [c["code"].lower() for c in svar["columns"] if c.get("type") != "c"]
            ir = dcols.index(reg_v["code"].lower())
            isn = dcols.index(sni_v["code"].lower())

            for rad in svar.get("data", []):
                v0 = rad["values"][0]
                if v0 in ("..", ".", "", None):
                    continue
                antal = int(round(float(v0)))
                rk = str(rad["key"][ir])
                sk = str(rad["key"][isn]).strip()
                stxt = sni_text_map.get(sk, sk)
                bransch = mappning_exakt_sni_klass(sk, stxt)
                if not bransch:
                    continue

                if rk == "00":
                    agg[("0000", ar_s, bransch)] += antal
                elif rk == "05":
                    agg[("05", ar_s, bransch)] += antal
                else:
                    if rk in ALLA_ENSKILDA_KOMMUNER:
                        agg[(rk, ar_s, bransch)] += antal
                    if not har_lan05 and rk in OSTERGOTLAND_KOMMUNER:
                        agg[("05", ar_s, bransch)] += antal
                    if not har_riket and len(rk) == 4:
                        agg[("0000", ar_s, bransch)] += antal

    ut_rader = []
    for (enh, ar_s, bransch), antal in agg.items():
        if enh not in MAL_ENHETER:
            continue
        ut_rader.append({
            "ar": ar_s,
            "kommun_kod": enh,
            "kommun_namn": MAL_ENHETER[enh],
            "sni_bransch": bransch,
            "sysselsatta_dagbef": antal,
        })

    cols = ["ar", "kommun_kod", "kommun_namn", "sni_bransch", "sysselsatta_dagbef"]
    if not ut_rader:
        return pd.DataFrame(columns=cols)

    df_sni = pd.DataFrame(ut_rader, columns=cols).sort_values(
        ["kommun_kod", "ar", "sysselsatta_dagbef"], ascending=[True, True, False]
    ).reset_index(drop=True)
    df_sni.to_csv("data_sni_dagbef_kommun.csv", sep=";", index=False, encoding="utf-8-sig")
    storlek_kb = os.path.getsize("data_sni_dagbef_kommun.csv") / 1024
    print(f"  ✔ Sparade 'data_sni_dagbef_kommun.csv' ({len(df_sni):,} rader, {storlek_kb:.1f} kB, årsdata {df_sni['ar'].min()}–{df_sni['ar'].max()}).", flush=True)
    return df_sni



mappning_till_huvudbransch_sni = mappning_exakt_sni_klass

def main():
    t0 = time.time()
    df_sni = hamta_sni_dagbef_kommun()
    if not df_sni.empty:
        sen_ar = df_sni["ar"].max()
        lk_sen = df_sni[(df_sni["kommun_kod"] == "0580") & (df_sni["ar"] == sen_ar)]
        rk_sen = df_sni[(df_sni["kommun_kod"] == "0000") & (df_sni["ar"] == sen_ar)].set_index("sni_bransch")["sysselsatta_dagbef"]
        lk_tot = lk_sen["sysselsatta_dagbef"].sum()
        rk_tot = rk_sen.sum()
        print(f"\nKvalitetskontroll SNI ({sen_ar}) – Linköping vs Riket:")
        for _, r in lk_sen.head(6).iterrows():
            s_lk = r["sysselsatta_dagbef"] / lk_tot if lk_tot else 0
            s_rk = (rk_sen.get(r["sni_bransch"], 0) / rk_tot) if rk_tot else 0
            lq = (s_lk / s_rk) if s_rk > 0 else 0
            print(f"  • {r['sni_bransch']:48s}: {int(r['sysselsatta_dagbef']):7,} pers | LQ={lq:.2f}")

        zip_namn = "steg5_sni_csv.zip"
        with zipfile.ZipFile(zip_namn, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.write("data_sni_dagbef_kommun.csv")
        print(f"\nKlart på {round(time.time() - t0, 1)} sek! Packade '{zip_namn}'.", flush=True)
        try:
            from google.colab import files
            files.download(zip_namn)
        except Exception:
            pass


if __name__ == "__main__":
    main()
