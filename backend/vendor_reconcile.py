import csv
import hashlib
import io
import math
import os
import re
import traceback
import zipfile
from datetime import date, datetime, time

import openpyxl
import pandas as pd

EMPLOYEE_MAP = {
    'rohit': 'Rohit Jain',
    'vinod': 'Vinod Kumar',
    'subhash': 'Subhash Verma',
    'vishnu': 'Vishnu Singh',
    'deepak': 'Deepak',
}

# Map FASTag tag IDs or chassis numbers (VINs) to registered truck numbers when needed.
# Example: "MAT790207M1H1B081": "RJ14GN1438"
TAG_VEHICLE_MAP = {}

SKIP_VEHICLE_TOKENS = {
    "TOTAL", "GRANDTOTAL", "SUBTOTAL", "VEHNO", "VEHICLENO",
    "OPENINGBALANCE", "UNKNOWN", "NONE", "NULL", "NAN",
}

MINITABLE_SKIP_WORDS = {
    "SNO", "SRNO", "SR", "DATE", "QTY", "LTR", "LTRS", "LITRE", "LITRES",
    "VOL", "VOLUME", "RATE", "PRICE", "AMT", "AMOUNT", "RS", "TOTAL",
    "VEH", "VEHNO", "VEHICLENO", "VEHICLENUMBER", "TRUCK", "TRUCKNO",
    "DIESEL", "REMARK", "REMARKS",
}


def _is_empty(val):
    if val is None:
        return True
    if isinstance(val, float) and math.isnan(val):
        return True
    try:
        if pd.isna(val):
            return True
    except Exception:
        pass
    s = str(val).strip().lower()
    return s in ("", "nan", "none", "nat")


def _safe_str(val):
    if _is_empty(val):
        return ""
    s = str(val).replace("\ufffd", " ")
    return re.sub(r"\s+", " ", s).strip()


def _norm_col(name):
    return re.sub(r"[^a-z0-9]+", "", str(name or "").lower())


def _to_float(val, strip_units=False):
    if _is_empty(val):
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        return None if math.isnan(f) else f
    s = _safe_str(val).replace(",", "")
    s = re.sub(r"/-$", "", s).strip()
    if strip_units:
        s = re.sub(r"(?:₹|rs\.?|inr|ltrs?|litres?|l\b)", "", s, flags=re.IGNORECASE).strip()
    else:
        s = re.sub(r"^(?:₹|rs\.?|inr)\s*", "", s, flags=re.IGNORECASE).strip()
    if not s:
        return None
    try:
        f = float(s)
        return None if math.isnan(f) else f
    except (ValueError, TypeError):
        return None


def _row_lookup(norm_row, *candidates):
    for cand in candidates:
        key = _norm_col(cand)
        if key in norm_row and not _is_empty(norm_row[key]):
            return norm_row[key]
    return None


def clean_vehicle(v):
    if _is_empty(v):
        return None
    if isinstance(v, float):
        v = str(int(v))
    raw_upper = str(v).strip().upper()
    cleaned = re.sub(r"[^A-Za-z0-9]", "", raw_upper)
    mapped = TAG_VEHICLE_MAP.get(cleaned) or TAG_VEHICLE_MAP.get(raw_upper)
    if mapped:
        cleaned = re.sub(r"[^A-Za-z0-9]", "", str(mapped)).upper()
    if len(cleaned) < 4 or cleaned in SKIP_VEHICLE_TOKENS:
        return None
    if not any(ch.isdigit() for ch in cleaned):
        return None
    return cleaned


def parse_date_str(d_val):
    if _is_empty(d_val):
        return datetime.now().strftime("%Y-%m-%d")
    if isinstance(d_val, datetime):
        return d_val.strftime("%Y-%m-%d")
    if isinstance(d_val, date):
        return d_val.strftime("%Y-%m-%d")
    d_str = _safe_str(d_val)
    for fmt in (
        "%d %b %Y %H:%M", "%d %b %Y %H:%M:%S",
        "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M:%S.%f",
        "%Y-%m-%d %H:%M",
        "%d-%m-%Y %H:%M:%S", "%d-%m-%Y %H:%M",
        "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M",
        "%d-%m-%y %H:%M:%S", "%d-%m-%y %H:%M",
        "%d/%m/%y %H:%M:%S", "%d/%m/%y %H:%M",
        "%d-%m-%Y", "%d/%m/%Y", "%Y-%m-%d",
        "%d-%m-%y", "%d/%m/%y",
        "%d %b %Y", "%d-%b-%Y", "%d/%b/%Y",
    ):
        try:
            return datetime.strptime(d_str.split(".")[0], fmt).strftime("%Y-%m-%d")
        except Exception:
            continue
    try:
        iso_first = bool(re.match(r"^\d{4}[-/]", d_str))
        dt = pd.to_datetime(d_val, dayfirst=not iso_first)
        return dt.strftime("%Y-%m-%d")
    except Exception:
        return datetime.now().strftime("%Y-%m-%d")


def parse_datetime_full(d_val):
    if _is_empty(d_val):
        return "-"
    if isinstance(d_val, datetime):
        return d_val.strftime("%d-%m-%Y %H:%M")
    if isinstance(d_val, date):
        return datetime(d_val.year, d_val.month, d_val.day).strftime("%d-%m-%Y %H:%M")
    d_str = _safe_str(d_val)
    for fmt in (
        "%d %b %Y %H:%M", "%d %b %Y %H:%M:%S",
        "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M:%S.%f",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%d %I:%M:%S %p", "%Y-%m-%d %I:%M %p",
        "%d-%b-%Y %I:%M:%S %p", "%d-%b-%Y %I:%M %p",
        "%d-%m-%Y %H:%M:%S", "%d-%m-%Y %H:%M",
        "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M",
        "%d-%m-%Y %I:%M:%S %p", "%d/%m/%Y %I:%M:%S %p",
        "%d-%m-%y %H:%M:%S", "%d-%m-%y %H:%M",
        "%d/%m/%y %H:%M:%S", "%d/%m/%y %H:%M",
        "%d-%m-%Y", "%d/%m/%Y", "%Y-%m-%d", "%d-%b-%Y",
    ):
        try:
            dt = datetime.strptime(d_str.split(".")[0], fmt)
            return dt.strftime("%d-%m-%Y %H:%M")
        except Exception:
            continue
    try:
        iso_first = bool(re.match(r"^\d{4}[-/]", d_str))
        dt = pd.to_datetime(d_val, dayfirst=not iso_first)
        return dt.strftime("%d-%m-%Y %H:%M")
    except Exception:
        return d_str


def _extract_time_hms(t_val):
    if _is_empty(t_val):
        return None
    if isinstance(t_val, datetime):
        return t_val.strftime("%H:%M:%S")
    if isinstance(t_val, time) or (hasattr(t_val, "hour") and hasattr(t_val, "minute")):
        return f"{t_val.hour:02d}:{t_val.minute:02d}:{getattr(t_val, 'second', 0):02d}"
    t_str = _safe_str(t_val)
    for fmt in ("%I:%M:%S %p", "%I:%M %p", "%H:%M:%S", "%H:%M"):
        try:
            return datetime.strptime(t_str, fmt).strftime("%H:%M:%S")
        except Exception:
            continue
    return None


def _combine_date_time(d_val, t_val=None):
    hms = _extract_time_hms(t_val)
    if hms:
        return f"{parse_date_str(d_val)} {hms}"
    return d_val


def make_fingerprint(*args):
    raw = "_".join(str(a or "").strip().upper() for a in args)
    return hashlib.md5(raw.encode("utf-8")).hexdigest()


def detect_employee(maker_name, description, remarks):
    combined = f"{maker_name or ''} {description or ''} {remarks or ''}".lower()
    for key, full_name in EMPLOYEE_MAP.items():
        if key in combined:
            return full_name
    return str(maker_name or description or "Office Staff").strip()


def extract_truck_and_reason(raw_text):
    if _is_empty(raw_text):
        return None, "General Expense", "Miscellaneous"

    text = _safe_str(raw_text)
    match_full = re.search(r"\b(RJ\s*14\s*[A-Z]{1,2}\s*\d{4})\b", text, re.IGNORECASE)
    if match_full:
        truck = re.sub(r"\s+", "", match_full.group(1)).upper()
        rem_text = text.replace(match_full.group(0), "").strip(" -:|/")
    else:
        match_4 = re.search(r"\b(\d{4})\b", text)
        if match_4:
            truck = match_4.group(1)
            rem_text = text.replace(truck, "").strip(" -:|/")
        else:
            truck = None
            rem_text = text

    clean_reason = rem_text or "Trip Expense"
    lower_r = clean_reason.lower()

    if "adv" in lower_r or "advance" in lower_r:
        category = "Advance"
    elif "salary" in lower_r or "वेतन" in lower_r:
        category = "Driver Salary"
    elif any(k in lower_r for k in ["repair", "maint", "tyre", "tire", "kamani", "grease", "bill", "glass", "tirpal", "त्रिपाल"]):
        category = "Repair"
    elif "uria" in lower_r or "urea" in lower_r:
        category = "Urea"
    elif any(k in lower_r for k in ["food", "bhatta", "kharcha"]):
        category = "Fooding"
    elif "toll" in lower_r or "fastag" in lower_r:
        category = "Toll Cash"
    elif any(k in lower_r for k in ["tea", "kachori", "welfare"]):
        category = "Staff Welfare"
    elif "unload" in lower_r or "loading" in lower_r:
        category = "Loading/Unloading"
    elif any(k in lower_r for k in ["diesel", "fuel", "hsd"]):
        category = "Diesel"
    else:
        category = "Miscellaneous"

    return truck, clean_reason, category


def _csv_rows_from_bytes(file_bytes: bytes):
    text = file_bytes.decode("utf-8-sig", errors="replace").replace("\ufffd", " ")
    return list(csv.reader(io.StringIO(text)))


def _build_norm_row(headers, row_vals):
    norm_row = {}
    for idx, col_name in enumerate(headers):
        nk = _norm_col(col_name)
        if not nk:
            continue
        val = row_vals[idx] if idx < len(row_vals) else None
        if nk not in norm_row or _is_empty(norm_row[nk]):
            norm_row[nk] = val
    return norm_row


def _parse_idfc_consolidated_csv(rows_csv, filename: str):
    header_idx = None
    for idx, row in enumerate(rows_csv[:30]):
        norm_cells = {_norm_col(c) for c in row if _safe_str(c)}
        if "uniquetransactionid" in norm_cells and ("debittag" in norm_cells or "pooltotag" in norm_cells):
            header_idx = idx
            break

    if header_idx is None:
        return None

    headers = [_safe_str(c) for c in rows_csv[header_idx]]
    records = []

    for raw_row in rows_csv[header_idx + 1:]:
        if not raw_row or all(_is_empty(c) for c in raw_row):
            continue
        nr = _build_norm_row(headers, raw_row)

        category = _safe_str(_row_lookup(nr, "Category")).lower()
        if category != "toll":
            continue

        activity = _safe_str(_row_lookup(nr, "Activity")).lower()
        debit_amt = _to_float(_row_lookup(nr, "Debit Tag", "DebitTag", "Amount(DR)", "Debit"))
        credit_amt = _to_float(_row_lookup(nr, "Credit Tag", "CreditTag", "Amount(CR)", "Credit"))

        if "toll debit" in activity or activity == "debit":
            if debit_amt is None or debit_amt <= 0:
                continue
            amt = round(float(debit_amt), 2)
            remarks = "FASTag Toll"
        elif any(k in activity for k in ("refund", "credit adjustment", "reversal", "credit")):
            if credit_amt is not None and credit_amt > 0:
                amt = -round(float(credit_amt), 2)
            elif debit_amt is not None and debit_amt < 0:
                amt = round(float(debit_amt), 2)
            else:
                continue
            remarks = "FASTag Refund"
        else:
            continue

        raw_veh = _row_lookup(
            nr,
            "Vehicle No", "Vehicle Number", "Vehicle", "VRN",
            "Registration No", "Reg No", "Tag ID", "Chassis No",
            "Licence Plate No", "License Plate No",
        )
        veh = clean_vehicle(raw_veh)
        if not veh:
            continue

        raw_dt = _row_lookup(
            nr,
            "Transaction Date Time", "Transaction Time", "Txn Date Time",
            "Txn Date & Time", "Transaction Date", "Txn Date",
            "Processing Date Time", "Processing Date", "Date",
        )
        raw_t = _row_lookup(nr, "Time", "Txn Time", "Transaction Time Only")
        combined_dt = _combine_date_time(raw_dt, raw_t) if raw_t and raw_t != raw_dt else raw_dt
        acct_dt = _row_lookup(nr, "Accounting Date Time", "Accounting Time", "Processing Date Time", "Processing Date") or combined_dt

        place = _safe_str(
            _row_lookup(nr, "Description", "Toll Plaza", "Toll Plaza Name", "Plaza Name", "Transaction Description", "Location")
        ) or "Toll Plaza"
        txn_id = _safe_str(_row_lookup(nr, "Unique Transaction ID", "Transaction Id", "Transaction ID")).lstrip("'").strip()
        bal = _to_float(_row_lookup(nr, "Balance", "Tag Balance", "Available Balance"))

        fp = txn_id if txn_id else make_fingerprint("IDFC", veh, combined_dt, place, amt)
        records.append({
            "vehicle": veh,
            "date": parse_date_str(combined_dt),
            "txn_time": parse_datetime_full(combined_dt),
            "acct_time": parse_datetime_full(acct_dt),
            "type": "FASTAG",
            "amount": float(amt),
            "liters": 0.0,
            "balance": float(bal) if bal is not None else None,
            "place": place,
            "remarks": remarks,
            "fingerprint": fp,
            "source_file": filename,
        })

    return records


def _parse_toll_summary_csv(rows_csv, filename: str):
    header_idx = None
    for idx, row in enumerate(rows_csv[:20]):
        norm_cells = {_norm_col(c) for c in row if _safe_str(c)}
        if "vehicle" in norm_cells and ("tollplaza" in norm_cells or "amountdr" in norm_cells):
            header_idx = idx
            break

    if header_idx is None:
        return None

    headers = [_safe_str(c) for c in rows_csv[header_idx]]
    records = []

    for raw_row in rows_csv[header_idx + 1:]:
        if not raw_row or all(_is_empty(c) for c in raw_row):
            continue
        nr = _build_norm_row(headers, raw_row)

        veh = clean_vehicle(_row_lookup(nr, "Vehicle", "Vehicle No", "Licence Plate No"))
        plaza = _safe_str(_row_lookup(nr, "Toll Plaza")) or "Toll Plaza"
        txn_type = _safe_str(_row_lookup(nr, "Transaction Type")).lower()
        if not veh or plaza.lower() == "opening balance" or "opening balance" in txn_type:
            continue

        amt_dr = _to_float(_row_lookup(nr, "Amount(DR)", "Amount (DR)"))
        amt_cr = _to_float(_row_lookup(nr, "Amount(CR)", "Amount (CR)"))
        if amt_dr is not None and amt_dr > 0:
            amt = round(float(amt_dr), 2)
            remarks = "FASTag Toll"
        elif amt_cr is not None and amt_cr > 0 and any(k in txn_type for k in ("refund", "credit", "reversal")):
            amt = -round(float(amt_cr), 2)
            remarks = "FASTag Refund"
        else:
            continue

        txn_t = _row_lookup(nr, "Transaction Time", "Transaction Date Time")
        acct_t = _row_lookup(nr, "Accounting Time", "Accounting Date Time") or txn_t
        bal = _to_float(_row_lookup(nr, "Balance"))
        t_id = _safe_str(_row_lookup(nr, "Transaction Id", "Transaction ID")).lstrip("'").strip()

        fp = t_id if t_id else make_fingerprint("TOLL", veh, txn_t or acct_t, plaza, amt)
        records.append({
            "vehicle": veh,
            "date": parse_date_str(txn_t or acct_t),
            "txn_time": parse_datetime_full(txn_t or acct_t),
            "acct_time": parse_datetime_full(acct_t),
            "type": "FASTAG",
            "amount": float(amt),
            "liters": 0.0,
            "balance": float(bal) if bal is not None else None,
            "place": plaza,
            "remarks": remarks,
            "fingerprint": fp,
            "source_file": filename,
        })

    return records


def _parse_icici_html_xls(file_bytes: bytes, filename: str):
    dfs = pd.read_html(io.BytesIO(file_bytes))
    if not dfs:
        return []
    df = dfs[0].copy()
    df.columns = [_safe_str(c) for c in df.iloc[0]]
    df = df.iloc[1:]
    records = []

    for _, row in df.iterrows():
        nr = {_norm_col(k): v for k, v in row.items()}
        veh = clean_vehicle(_row_lookup(nr, "Licence Plate No", "License Plate No", "Vehicle"))
        if not veh:
            continue
        amt = _to_float(_row_lookup(nr, "Amount(DR)", "Amount (DR)")) or 0.0
        bal = _to_float(_row_lookup(nr, "Balance"))
        raw_time = _row_lookup(nr, "Transaction Date Time", "Accounting Date Time")
        acct_time = _row_lookup(nr, "Accounting Date Time") or raw_time
        desc = _safe_str(_row_lookup(nr, "Transaction Description") or "FASTag Plaza").replace("Plaza Name:", "").strip()
        t_id = _safe_str(_row_lookup(nr, "Transaction ID", "Transaction Id")).lstrip("'").strip()

        fp = t_id if t_id else make_fingerprint(veh, raw_time, desc, amt)
        records.append({
            "vehicle": veh,
            "date": parse_date_str(raw_time),
            "txn_time": parse_datetime_full(raw_time),
            "acct_time": parse_datetime_full(acct_time),
            "type": "FASTAG",
            "amount": float(amt),
            "liters": 0.0,
            "balance": float(bal) if bal is not None else None,
            "place": desc or "FASTag Plaza",
            "remarks": "FASTag Toll",
            "fingerprint": fp,
            "source_file": filename,
        })
    return records


def _read_excel_grid(file_bytes: bytes, filename: str):
    fname = filename.lower()
    if fname.endswith((".xlsx", ".xlsm")):
        wb = openpyxl.load_workbook(io.BytesIO(file_bytes), data_only=True)
        ws = wb.active
        return [[ws.cell(r, c).value for c in range(1, ws.max_column + 1)] for r in range(1, ws.max_row + 1)]
    df_grid = pd.read_excel(io.BytesIO(file_bytes), header=None)
    return df_grid.values.tolist()


def _is_veh_header_cell(val):
    s = _norm_col(val)
    if not s:
        return False
    return s in ("vehno", "vehicleno", "vehiclenumber", "veh", "truckno", "vehiclenocardidentifier") or (
        "veh" in s and ("no" in s or "number" in s)
    )


def _looks_like_date_val(val):
    if isinstance(val, (datetime, date)):
        return True
    s = _safe_str(val)
    return bool(
        re.match(r"^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}", s)
        or re.match(r"^\d{4}[-/]\d{1,2}[-/]\d{1,2}", s)
        or re.match(r"^\d{1,2}[-\s][A-Za-z]{3}[-\s]\d{2,4}", s)
    )


def _extract_mini_table_blocks(grid, start_row, filename, fallback_date):
    records = []
    if start_row >= len(grid):
        return records

    active_blocks = []  # each: dict(start, end, veh_col, pump, date_col, qty_col, amt_col, rate_col, serial_col, last_date)

    for r_idx in range(start_row, len(grid)):
        row = grid[r_idx]
        if all(_is_empty(c) for c in row):
            active_blocks = []
            continue

        veh_cols = [c for c, val in enumerate(row) if _is_veh_header_cell(val)]
        new_blocks = []
        if veh_cols:
            # Close any existing blocks whose range overlaps any new veh_col
            active_blocks = [b for b in active_blocks if not any(b["start"] <= vc <= b["end"] for vc in veh_cols)]

            prev_row = grid[r_idx - 1] if r_idx > 0 else []
            next_row = grid[r_idx + 1] if r_idx + 1 < len(grid) else []
            next2_row = grid[r_idx + 2] if r_idx + 2 < len(grid) else []

            for i, vc in enumerate(veh_cols):
                claimed_max = max((b["end"] for b in active_blocks if b["end"] < vc), default=-1)
                prev_new_end = new_blocks[-1]["end"] if new_blocks else -1
                left_limit = max(claimed_max, prev_new_end) + 1

                next_vc = veh_cols[i + 1] if i + 1 < len(veh_cols) else len(row)
                claimed_min = min((b["start"] for b in active_blocks if b["start"] > vc), default=len(row))
                right_limit = min(next_vc, claimed_min) - 1

                # Scan left from vc to find c_start
                c_start = vc
                c = vc - 1
                while c >= left_limit:
                    hdr_tok = _norm_col(row[c])
                    has_data = (
                        not _is_empty(row[c])
                        or (c < len(next_row) and not _is_empty(next_row[c]))
                        or (c < len(next2_row) and not _is_empty(next2_row[c]))
                    )
                    if not has_data:
                        break
                    c_start = c
                    if hdr_tok in ("sno", "srno", "sr"):
                        break
                    c -= 1

                # Scan right from vc only for trailing metric columns belonging to this block
                c_end = vc
                c = vc + 1
                while c <= right_limit:
                    hdr_tok = _norm_col(row[c])
                    if hdr_tok in ("sno", "srno", "sr", "date"):
                        break
                    if any(k in hdr_tok for k in ("amt", "amount", "rs", "total", "ltr", "litre", "qty", "vol", "rate", "price")):
                        c_end = c
                        c += 1
                        continue
                    # Also check if unlabeled trailing column before a gap holds a value (> 20) while not looking like next S.No
                    next_val = next_row[c] if c < len(next_row) else None
                    next2_val = next2_row[c] if c < len(next2_row) else None
                    if _is_empty(row[c]) and next_val is not None:
                        next_num = _to_float(next_val, strip_units=True)
                        next2_is_date = (c + 1 < len(next_row)) and _looks_like_date_val(next_row[c + 1])
                        if next_num is not None and not (next_num == 1 and next2_is_date):
                            c_end = c
                            c += 1
                            continue
                    break

                # Detect column roles + pump name banner inside [c_start..c_end]
                pump_candidates = []
                date_col = qty_col = amt_col = rate_col = serial_col = None

                for c in range(c_start, c_end + 1):
                    hdr_raw = _safe_str(row[c]) if c < len(row) else ""
                    hdr_nk = _norm_col(hdr_raw)
                    if c == vc:
                        continue
                    if hdr_nk in ("sno", "srno", "sr"):
                        serial_col = c
                    elif "date" in hdr_nk:
                        date_col = c
                    elif any(k in hdr_nk for k in ("ltr", "litre", "qty", "vol", "diesel")):
                        qty_col = c
                    elif any(k in hdr_nk for k in ("rate", "price")):
                        rate_col = c
                    elif any(k in hdr_nk for k in ("amt", "amount", "rs", "value", "total")):
                        amt_col = c
                    elif hdr_raw and hdr_nk not in MINITABLE_SKIP_WORDS and not any(ch.isdigit() for ch in hdr_nk):
                        pump_candidates.append(hdr_raw)

                # Also inspect prev_row across [c_start..c_end] for a banner pump name if row[r] didn't have one
                if not pump_candidates and prev_row:
                    for c in range(c_start, min(c_end + 1, len(prev_row))):
                        banner = _safe_str(prev_row[c])
                        bnk = _norm_col(banner)
                        if banner and bnk not in MINITABLE_SKIP_WORDS and not any(ch.isdigit() for ch in bnk):
                            pump_candidates.append(banner)

                pump_name = pump_candidates[0] if pump_candidates else "Manual Fuel Pump"
                new_blocks.append({
                    "start": c_start,
                    "end": c_end,
                    "veh_col": vc,
                    "pump": pump_name,
                    "date_col": date_col,
                    "qty_col": qty_col,
                    "amt_col": amt_col,
                    "rate_col": rate_col,
                    "serial_col": serial_col,
                    "last_date": fallback_date,
                })

            # Also close any existing block that overlaps new_blocks before parsing pre-existing blocks on this row
            if not active_blocks:
                active_blocks = new_blocks
                continue

        # Parse pre-existing active blocks on this row (staggered side-by-side tables)
        surviving_blocks = []
        for blk in active_blocks:
            c_start, c_end, vc = blk["start"], blk["end"], blk["veh_col"]
            slice_vals = [row[c] if c < len(row) else None for c in range(c_start, c_end + 1)]
            if all(_is_empty(v) for v in slice_vals):
                continue

            slice_text = " ".join(_safe_str(v).lower() for v in slice_vals)
            if "total" in slice_text:
                continue

            raw_veh = row[vc] if vc < len(row) else None
            veh = clean_vehicle(raw_veh)
            if not veh:
                surviving_blocks.append(blk)
                continue

            # Date extraction
            d_val = row[blk["date_col"]] if (blk["date_col"] is not None and blk["date_col"] < len(row)) else None
            detected_date_col = blk["date_col"]
            if _is_empty(d_val):
                for c in range(c_start, c_end + 1):
                    if c == vc:
                        continue
                    cell = row[c] if c < len(row) else None
                    if _looks_like_date_val(cell):
                        d_val = cell
                        detected_date_col = c
                        break
            if not _is_empty(d_val):
                date_str = parse_date_str(d_val)
                blk["last_date"] = date_str
            else:
                date_str = blk["last_date"] or fallback_date

            # Identify serial column automatically if first cell in slice is small int right before date_col
            auto_serial_col = blk["serial_col"]
            if auto_serial_col is None and detected_date_col is not None and detected_date_col > c_start:
                maybe_sr = _to_float(row[c_start] if c_start < len(row) else None)
                if maybe_sr is not None and float(maybe_sr).is_integer() and 1 <= maybe_sr <= 200:
                    auto_serial_col = c_start

            # Extract liters and amount
            liters = _to_float(row[blk["qty_col"]], strip_units=True) if (blk["qty_col"] is not None and blk["qty_col"] < len(row)) else None
            amt = _to_float(row[blk["amt_col"]], strip_units=True) if (blk["amt_col"] is not None and blk["amt_col"] < len(row)) else None
            rate = _to_float(row[blk["rate_col"]], strip_units=True) if (blk["rate_col"] is not None and blk["rate_col"] < len(row)) else None

            unclassified_nums = []
            for c in range(c_start, c_end + 1):
                if c in (vc, detected_date_col, auto_serial_col, blk["qty_col"], blk["amt_col"], blk["rate_col"]):
                    continue
                cell = row[c] if c < len(row) else None
                if _is_empty(cell):
                    continue
                cell_s = _safe_str(cell)
                if re.match(r"^[\d,.]+\s*(?:ltrs?|litres?|l)$", cell_s, flags=re.IGNORECASE):
                    parsed_ltr = _to_float(cell_s, strip_units=True)
                    if parsed_ltr is not None and liters is None:
                        liters = parsed_ltr
                    continue
                num = _to_float(cell, strip_units=True)
                if num is not None:
                    unclassified_nums.append(num)

            if amt is None and unclassified_nums:
                # If no labeled amount column, largest value in manual fill rows is total rupee amount (> liters)
                if liters is not None:
                    non_ltr = [n for n in unclassified_nums if rate is None or abs(n - rate) > 0.01]
                    if non_ltr:
                        amt = max(non_ltr)
                elif len(unclassified_nums) >= 2:
                    amt = max(unclassified_nums)
                    rest = [n for n in unclassified_nums if n != amt]
                    if len(rest) == 1:
                        liters = rest[0]
                    elif rest:
                        # Distinguish liters from fuel rate (~₹80-125/L) using amt / candidate
                        best = [n for n in rest if n > 0 and 75.0 <= (amt / n) <= 130.0]
                        liters = best[0] if best else min(rest)

            if amt is not None and amt > 0:
                vol = round(float(liters or 0.0), 2)
                amt_clean = round(float(amt), 2)
                pump = blk["pump"]
                fp = make_fingerprint("DIESEL_MANUAL", veh, date_str, pump, vol, amt_clean)
                records.append({
                    "vehicle": veh,
                    "date": date_str,
                    "txn_time": parse_datetime_full(d_val if not _is_empty(d_val) else date_str),
                    "acct_time": parse_datetime_full(d_val if not _is_empty(d_val) else date_str),
                    "type": "DIESEL",
                    "amount": float(amt_clean),
                    "liters": float(vol),
                    "place": pump,
                    "remarks": f"Fuel ({vol} Ltrs)",
                    "fingerprint": fp,
                    "source_file": filename,
                })

            surviving_blocks.append(blk)

        active_blocks = surviving_blocks + new_blocks

    return records


def _looks_like_diesel_grid(grid):
    for row in grid[:30]:
        row_str = " ".join(_safe_str(v).lower() for v in row if not _is_empty(v))
        if ("veh" in row_str and "no" in row_str) or ("card" in row_str and "identifier" in row_str) or (
            ("volume" in row_str or "litre" in row_str) and "amount" in row_str
        ):
            return True
    return False


def _parse_diesel_excel(file_bytes: bytes, filename: str):
    grid = _read_excel_grid(file_bytes, filename)
    if not grid:
        return []

    header_idx = None
    for idx, row in enumerate(grid[:30]):
        row_str = " ".join(_safe_str(v).lower() for v in row if not _is_empty(v))
        if ("veh" in row_str and "no" in row_str) or ("card" in row_str and "identifier" in row_str) or (
            ("volume" in row_str or "litre" in row_str) and "amount" in row_str
        ):
            header_idx = idx
            break

    if header_idx is None:
        header_idx = 14 if "customertransaction" in filename.lower() else 10
        if header_idx >= len(grid):
            return []

    headers = [_safe_str(c) for c in grid[header_idx]]
    records = []
    saw_data = False
    blank_streak = 0
    mini_start_idx = None

    for r_idx in range(header_idx + 1, len(grid)):
        raw_row = grid[r_idx]
        if all(_is_empty(c) for c in raw_row):
            blank_streak += 1
            if saw_data or blank_streak >= 2:
                mini_start_idx = r_idx + 1
                break
            continue
        blank_streak = 0
        nr = _build_norm_row(headers, raw_row)

        cr_dr = _safe_str(_row_lookup(nr, "Credit / Debit", "Credit/Debit")).lower()
        if cr_dr in ("credit", "reversal", "cr"):
            continue

        raw_veh = _row_lookup(
            nr,
            "veh.no.", "veh. No.", "VEH. NO.", "VEHNO.", "Vehicle Number",
            "Vehicle No", "Vehicle No./Card Identifier",
        )
        veh = clean_vehicle(raw_veh)
        if not veh:
            custom_card = _row_lookup(nr, "Custom Card Name")
            veh = clean_vehicle(custom_card)

        amt = _to_float(
            _row_lookup(
                nr,
                "Total Transaction Amount (Rs.)", "Total Transaction Amount",
                "Fuel Amount(Rs.)", "Fuel Amount", "Amount",
            )
        )
        vol = _to_float(
            _row_lookup(
                nr,
                "Product Volume /  Quantity (Litres)", "Product Volume / Quantity (Litres)",
                "Volume(Ltr.)", "Volume", "Quantity (Litres)", "Quantity",
            )
        )
        if vol is None:
            vol = 0.0

        d_val = _row_lookup(nr, "Transaction Date", "Txn Date", "Date")
        t_val = _row_lookup(nr, "Transaction Time", "Txn Time", "Time")
        combined_dt = _combine_date_time(d_val, t_val)

        if veh and amt is not None and amt > 0:
            saw_data = True
            station = _safe_str(
                _row_lookup(nr, "Fuel Station Name (Retail Outlet Name)", "Retail Outlet Name", "Fuel Station Name", "Outlet Name")
            )
            if not station:
                city = _safe_str(_row_lookup(nr, "Fuel Station (Retail Outlet) City", "City"))
                state = _safe_str(_row_lookup(nr, "Fuel Station (Retail Outlet) State", "State"))
                station = ", ".join(p for p in (city, state) if p) or "Fuel Pump"

            t_id = _safe_str(
                _row_lookup(nr, "Txn Id", "Transaction ID", "Invoice No", "Original Transaction Id")
            ).lstrip("'").strip()

            vol_clean = round(float(vol), 2)
            amt_clean = round(float(amt), 2)
            date_str = parse_date_str(combined_dt)
            dt_full = parse_datetime_full(combined_dt)
            fp = t_id if t_id else make_fingerprint("DIESEL", veh, combined_dt, station, vol_clean, amt_clean)

            records.append({
                "vehicle": veh,
                "date": date_str,
                "txn_time": dt_full,
                "acct_time": dt_full,
                "type": "DIESEL",
                "amount": float(amt_clean),
                "liters": float(vol_clean),
                "place": station,
                "remarks": f"Fuel ({vol_clean} Ltrs)",
                "fingerprint": fp,
                "source_file": filename,
            })

    if mini_start_idx is not None:
        fallback_date = records[-1]["date"] if records else datetime.now().strftime("%Y-%m-%d")
        records.extend(_extract_mini_table_blocks(grid, mini_start_idx, filename, fallback_date))

    return records


def _parse_omni_excel(file_bytes: bytes, filename: str):
    df = pd.read_excel(io.BytesIO(file_bytes))
    records = []
    for _, row in df.iterrows():
        notes = _safe_str(row.get("TrxnNotes"))
        truck_code, reason, category = extract_truck_and_reason(notes)
        amt = _to_float(row.get("Amount"))
        txn_type = _safe_str(row.get("TransactionType")).upper()

        if amt is not None and amt >= 0 and txn_type == "DEBIT":
            employee = detect_employee(_safe_str(row.get("MakerName")), "", "")
            recipient = _safe_str(row.get("RecipientName"))
            d_val = row.get("TransactionDate")
            fp = make_fingerprint(employee, d_val, amt, recipient, notes)

            records.append({
                "vehicle": clean_vehicle(truck_code),
                "date": parse_date_str(d_val),
                "txn_time": parse_datetime_full(d_val),
                "acct_time": parse_datetime_full(d_val),
                "type": "EMPLOYEE_EXPENSE",
                "action_type": "DISBURSED",
                "category": category,
                "amount": float(round(amt, 2)),
                "liters": 0.0,
                "place": recipient or employee,
                "employee": employee,
                "remarks": reason,
                "raw_notes": notes or (recipient or reason),
                "fingerprint": fp,
                "source_file": filename or "OMNI",
            })
    return records


def _parse_ifleet_excel(file_bytes: bytes, filename: str):
    df = pd.read_excel(io.BytesIO(file_bytes))
    records = []
    for _, row in df.iterrows():
        desc = _safe_str(row.get("Description"))
        rem = _safe_str(row.get("Remarks"))
        combined = f"{desc} {rem}".strip()
        truck_code, reason, category = extract_truck_and_reason(combined)

        debit = _to_float(row.get("Debit"))
        credit = _to_float(row.get("Credit"))
        d_val = row.get("TransactionDate")
        t_id = _safe_str(row.get("Transaction ID")).lstrip("'").strip()
        employee = detect_employee(_safe_str(row.get("User Name")), desc, rem)

        if debit is not None and debit >= 0:
            fp = t_id if t_id else make_fingerprint(employee, d_val, debit, "LOADED")
            records.append({
                "vehicle": clean_vehicle(truck_code),
                "date": parse_date_str(d_val),
                "txn_time": parse_datetime_full(d_val),
                "acct_time": parse_datetime_full(d_val),
                "type": "EMPLOYEE_EXPENSE",
                "action_type": "LOADED",
                "category": category,
                "amount": float(round(debit, 2)),
                "liters": 0.0,
                "place": "Float Loaded",
                "employee": employee,
                "remarks": reason or "Card Money Added",
                "raw_notes": combined,
                "fingerprint": fp,
                "source_file": filename or "I_FLEET",
            })
        elif credit is not None and credit >= 0:
            fp = t_id if t_id else make_fingerprint(employee, d_val, credit, "RETURNED")
            records.append({
                "vehicle": clean_vehicle(truck_code),
                "date": parse_date_str(d_val),
                "txn_time": parse_datetime_full(d_val),
                "acct_time": parse_datetime_full(d_val),
                "type": "EMPLOYEE_EXPENSE",
                "action_type": "RETURNED",
                "category": "Refund/Return",
                "amount": float(round(credit, 2)),
                "liters": 0.0,
                "place": "Float Returned",
                "employee": employee,
                "remarks": reason or "Advance Returned",
                "raw_notes": combined,
                "fingerprint": fp,
                "source_file": filename or "I_FLEET",
            })
    return records


def _parse_single_file(file_bytes: bytes, filename: str):
    fname = (filename or "").lower()

    # 1. HTML .xls ICICI online statement
    if "onlinestatement" in fname or fname.endswith(".xls"):
        head_low = file_bytes[:2048].lower()
        looks_html = b"<html" in head_low or b"<table" in head_low or "onlinestatement" in fname
        if looks_html:
            try:
                recs = _parse_icici_html_xls(file_bytes, filename)
                if recs or b"<table" in head_low:
                    return recs
            except ImportError:
                traceback.print_exc()
                raise
            except Exception:
                if "onlinestatement" in fname and b"<table" in head_low:
                    traceback.print_exc()
                    raise

    # 2. CSV (detected by extension OR text CSV content check)
    if fname.endswith(".csv"):
        rows_csv = _csv_rows_from_bytes(file_bytes)
        idfc = _parse_idfc_consolidated_csv(rows_csv, filename)
        if idfc is not None:
            return idfc
        toll = _parse_toll_summary_csv(rows_csv, filename)
        if toll is not None:
            return toll
        return []

    # 3. Omni / I-Fleet / Diesel / generic Excel
    if "omni" in fname and fname.endswith((".xlsx", ".xlsm", ".xls")):
        return _parse_omni_excel(file_bytes, filename)

    if "fleet" in fname and fname.endswith((".xlsx", ".xlsm", ".xls")):
        return _parse_ifleet_excel(file_bytes, filename)

    if fname.endswith((".xlsx", ".xlsm", ".xls")):
        if any(k in fname for k in ("sales transaction", "sale trans", "customertransaction", "hpcl", "bpcl", "diesel")):
            return _parse_diesel_excel(file_bytes, filename)
        # Content-based Excel fallback if renamed
        grid = _read_excel_grid(file_bytes, filename)
        if _looks_like_diesel_grid(grid):
            return _parse_diesel_excel(file_bytes, filename)
        df_peek = pd.read_excel(io.BytesIO(file_bytes), nrows=5)
        cols_low = {_norm_col(c) for c in df_peek.columns}
        if "trxnnotes" in cols_low:
            return _parse_omni_excel(file_bytes, filename)
        if "username" in cols_low and ("debit" in cols_low or "credit" in cols_low):
            return _parse_ifleet_excel(file_bytes, filename)
        return []

    # Unknown extension fallback: try CSV content detection (e.g., renamed files without .csv)
    try:
        rows_csv = _csv_rows_from_bytes(file_bytes)
        idfc = _parse_idfc_consolidated_csv(rows_csv, filename)
        if idfc is not None:
            return idfc
        toll = _parse_toll_summary_csv(rows_csv, filename)
        if toll is not None:
            return toll
    except Exception:
        pass

    return []


def _expand_zip_entries(file_bytes: bytes, zip_filename: str, _depth=0):
    if _depth > 3:
        raise ValueError(f"ZIP nesting depth exceeded in {zip_filename}")
    entries = []
    with zipfile.ZipFile(io.BytesIO(file_bytes)) as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            raw_path = info.filename.replace("\\", "/")
            parts = [p for p in raw_path.split("/") if p]
            if not parts:
                continue
            if any(p == "__MACOSX" for p in parts):
                continue
            base = parts[-1]
            if base.startswith("._") or base == ".DS_Store":
                continue
            inner_bytes = zf.read(info.filename)
            if base.lower().endswith(".zip") or zipfile.is_zipfile(io.BytesIO(inner_bytes)):
                entries.extend(_expand_zip_entries(inner_bytes, base, _depth + 1))
            else:
                entries.append((base, inner_bytes))
    return entries


def parse_vendor_file_detailed(file_bytes: bytes, filename: str):
    """Parses an uploaded file (or .zip archive) and returns (records, parse_errors)."""
    records = []
    parse_errors = []
    fname = (filename or "").lower()

    if fname.endswith(".zip") or (file_bytes[:4] == b"PK\x03\x04" and not fname.endswith((".xlsx", ".xlsm"))):
        try:
            inner_entries = _expand_zip_entries(file_bytes, filename)
        except Exception as exc:
            traceback.print_exc()
            return [], [f"{filename}: Failed to read ZIP archive ({exc})"]

        if not inner_entries:
            return [], [f"{filename}: ZIP archive contains no supported statement files"]

        for inner_name, inner_bytes in inner_entries:
            if not inner_name.lower().endswith((".xlsx", ".xls", ".xlsm", ".csv")):
                continue
            try:
                records.extend(_parse_single_file(inner_bytes, inner_name))
            except Exception as exc:
                traceback.print_exc()
                parse_errors.append(f"{filename} -> {inner_name}: {exc}")
        return records, parse_errors

    try:
        records = _parse_single_file(file_bytes, filename)
    except Exception as exc:
        traceback.print_exc()
        parse_errors.append(f"{filename}: {exc}")

    return records, parse_errors


def parse_vendor_file(file_bytes: bytes, filename: str):
    """Parses an uploaded file or .zip archive and raises if a parse error occurs."""
    records, parse_errors = parse_vendor_file_detailed(file_bytes, filename)
    if parse_errors and not records:
        raise RuntimeError("; ".join(parse_errors))
    return records
