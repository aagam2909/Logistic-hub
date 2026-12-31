from fastapi import FastAPI, HTTPException, UploadFile, File, Form, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.formatting.rule import FormulaRule
from openpyxl.utils import get_column_letter
from pydantic import BaseModel
from database import get_db_connection
from datetime import date, datetime, timedelta, timezone
import os
import io
import re
import psycopg2
from psycopg2 import errors
import requests
import shutil
import json
import time
import traceback
import threading
import concurrent.futures
import pandas as pd
from dotenv import load_dotenv
from typing import Optional, List
from vendor_reconcile import parse_vendor_file, parse_vendor_file_detailed

load_dotenv()
TAABI_API_KEY = (os.getenv("TAABI_API_KEY") or "").strip()
GOOGLE_MAPS_API_KEY = (os.getenv("GOOGLE_MAPS_API_KEY") or "").strip()

app = FastAPI(title="Jain Freight Carrier")

app.add_middleware(
    CORSMiddleware, 
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "https://logistic-hub-ten.vercel.app",
        "https://logistic-hub-grfb.onrender.com"
    ], 
    allow_credentials=True,
    allow_methods=["*"], 
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
)

os.makedirs("uploads", exist_ok=True)

@app.get("/health")
def health_check():
    return {"status": "ok"}

def safe_float(val):
    try:
        if val is None or val == '': 
            return 0.0
        return float(val)
    except (ValueError, TypeError):
        return 0.0

DRIVER_ADV_TEXT_RE = re.compile(r'\bADV(?:\.|ANCE\b|\b)', re.IGNORECASE)

def round_nearest_500(val):
    """Half-up rounding matching Excel ROUND(val/500, 0)*500."""
    v = safe_float(val)
    if v <= 0:
        return 0
    return int((v / 500.0) + 0.5) * 500

def compute_driver_adv_paid(entries):
    """Sums driver advance payouts from driver_hisaab_entries only (never client adv_amt)."""
    if isinstance(entries, str):
        try:
            entries = json.loads(entries or '[]')
        except Exception:
            return 0.0
    if not isinstance(entries, list):
        return 0.0
    total = 0.0
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        cat = str(entry.get("category") or "").strip().lower()
        if cat in ("driver advance", "advance", "driver_advance"):
            total += safe_float(entry.get("amount"))
        elif cat == "miscellaneous":
            text = f"{entry.get('reason') or ''} {entry.get('place') or ''}".strip()
            if DRIVER_ADV_TEXT_RE.search(text):
                total += safe_float(entry.get("amount"))
    return round(total, 2)

def enrich_trip_driver_advance(trip_dict):
    """Attaches synced driver_adv_round_off, driver_adv_paid, and driver_adv_pending to a trip dict."""
    if not isinstance(trip_dict, dict):
        return trip_dict
    km = safe_float(trip_dict.get("total_km"))
    driver_adv_round_off = round_nearest_500(km * 3.5)
    hisaab_adv_paid = compute_driver_adv_paid(trip_dict.get("driver_hisaab_entries"))
    if hisaab_adv_paid > 0:
        driver_adv_paid = round(hisaab_adv_paid, 2)
    elif trip_dict.get("driver_paid"):
        driver_adv_paid = float(driver_adv_round_off)
    else:
        driver_adv_paid = 0.0
    driver_adv_pending = round(driver_adv_round_off - driver_adv_paid, 2)
    trip_dict["driver_adv_round_off"] = driver_adv_round_off
    trip_dict["driver_adv_paid"] = driver_adv_paid
    trip_dict["driver_adv_pending"] = driver_adv_pending
    return trip_dict

def get_current_user(request: Request) -> str:
    return request.headers.get("X-Username") or request.headers.get("x-username") or "System"

def clean_vehicle(v):
    if not v or pd.isna(v):
        return None
    if isinstance(v, float):
        v = str(int(v))
    cleaned = re.sub(r'[^A-Za-z0-9]', '', str(v)).upper()
    return cleaned if len(cleaned) >= 4 else None

# STRICT 4-DIGIT MATCHING
def is_vehicle_match(sheet_veh, db_veh):
    s = clean_vehicle(sheet_veh)
    d = clean_vehicle(db_veh)
    if not s or not d:
        return False
    if s == d:
        return True
    # Avoid false partial suffix matches on 17-char VIN/chassis IDs without 4 trailing digits
    if (len(s) == 17 and not re.search(r'\d{4}$', s)) or (len(d) == 17 and not re.search(r'\d{4}$', d)):
        return False

    digits_s = re.sub(r'\D', '', s)
    digits_d = re.sub(r'\D', '', d)
    if len(digits_s) >= 4 and len(digits_d) >= 4:
        if digits_s[-4:] == digits_d[-4:]:
            return True
            
    return False

class TripCreate(BaseModel):
    vehicle_number: str
    source_city: str
    destination_city: str
    party_name: Optional[str] = ""
    owner_name: Optional[str] = ""
    gta_name: Optional[str] = ""
    lr_no: Optional[str] = ""
    eway_bill: Optional[str] = "" 
    eway_bill_expiry: Optional[date] = None
    trip_start_date: Optional[date] = date.today()
    reported_date: Optional[date] = None
    unloading_date: Optional[date] = None
    lw: Optional[str] = ""
    freight_amount: Optional[float] = 0.0 
    total_km: Optional[float] = 0.0

class TripCompleteUpdate(BaseModel):
    actual_delivery_date: date
    reported_date: Optional[date] = None
    unloading_date: Optional[date] = None
    pod_image_path: Optional[str] = None
    trip_unloaded: Optional[bool] = False
    amount_cleared: Optional[bool] = False
    cleared_amount: Optional[float] = 0.0
    cleared_date: Optional[date] = None
    pod_status: Optional[str] = 'Pending'
    pod_arrived_office_date: Optional[date] = None
    pod_forwarded_client_date: Optional[date] = None
    pod_received_client_date: Optional[date] = None

class ChecklistUpdate(BaseModel):
    trip_unloaded: bool
    reported_date: Optional[date] = None
    unloading_date: Optional[date] = None
    amount_cleared: bool
    cleared_amount: Optional[float] = 0.0
    cleared_date: Optional[date] = None
    pod_status: Optional[str] = 'Pending'
    pod_arrived_office_date: Optional[date] = None
    pod_forwarded_client_date: Optional[date] = None
    pod_received_client_date: Optional[date] = None

class PODUpdate(BaseModel):
    pod_status: str
    pod_arrived_office_date: Optional[date] = None
    pod_forwarded_client_date: Optional[date] = None
    pod_received_client_date: Optional[date] = None

class DriverCreate(BaseModel):
    name: str
    dl_number: str
    aadhaar_number: Optional[str] = None
    mobile_number: Optional[str] = None
    dl_expiry_date: Optional[date] = None
    is_active: Optional[bool] = True
    status: Optional[str] = 'Active'
    status_note: Optional[str] = ''

class DriverUpdate(BaseModel):
    name: str
    dl_number: str
    aadhaar_number: Optional[str] = None
    mobile_number: Optional[str] = None
    dl_expiry_date: Optional[date] = None
    is_active: Optional[bool] = None
    status: Optional[str] = None
    status_note: Optional[str] = None

class DriverStatusUpdate(BaseModel):
    is_active: bool
    status_note: Optional[str] = None

class AssetUpdate(BaseModel):
    driver_name: str
    per_km_rate: Optional[float] = 0.0
    current_status: Optional[str] = 'Available'
    compensation_type: Optional[str] = 'KM_4_5'
    mileage: Optional[float] = 0.0
    fixed_salary: Optional[float] = 0.0
    fastag_tag: Optional[str] = None

class DriverSettleUpdate(BaseModel):
    trip_id: int
    payment_date: date

class TrackingUpdate(BaseModel):
    tracking_location: str
    tracking_status: str
    yesterday_km: Optional[str] = ""
    tracking_reason: Optional[str] = ""

class DriverHisaabItem(BaseModel):
    amount: float
    date: str
    category: str
    liters: Optional[float] = 0.0
    place: Optional[str] = ""
    reason: Optional[str] = ""
    employee: Optional[str] = ""

_geocode_cache = {}

def _strip_plus_code(text: str) -> str:
    if not text:
        return ""
    cleaned = re.sub(r'^[A-Z0-9]{4,8}\+[A-Z0-9]{2,4}[,\s]*', '', str(text).strip())
    cleaned = re.sub(r',?\s*\b\d{6}\b,?\s*India$', '', cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r',?\s*India$', '', cleaned, flags=re.IGNORECASE)
    return cleaned.strip(" ,")

_bulk_taabi_lock = threading.Lock()
_bulk_taabi_cache = {"ts": 0.0, "data": {}}
_BULK_TAABI_TTL = 60.0

_ysd_cache_lock = threading.Lock()
_ysd_cache = {"date": "", "ts": 0.0, "data": {}, "refreshing": False}
_YSD_CACHE_TTL = 900.0

def _trigger_ysd_refresh_async(vehicle_numbers, bulk_gps, today_ist_str):
    with _ysd_cache_lock:
        if _ysd_cache.get("refreshing"):
            return
        _ysd_cache["refreshing"] = True

    def _worker():
        try:
            def _fetch_one(vn):
                gps_info = _find_in_bulk_map(bulk_gps, vn) or {}
                internal_id = gps_info.get("internal_id")
                if not internal_id:
                    return vn, 0
                return vn, get_taabi_yesterday_distance(internal_id)

            new_data = {}
            with concurrent.futures.ThreadPoolExecutor(max_workers=10) as executor:
                for vn, dist in executor.map(_fetch_one, vehicle_numbers):
                    new_data[vn] = dist
            with _ysd_cache_lock:
                if _ysd_cache.get("date") != today_ist_str:
                    _ysd_cache["data"] = {}
                _ysd_cache["date"] = today_ist_str
                _ysd_cache["ts"] = time.time()
                _ysd_cache["data"].update(new_data)
        except Exception as e:
            print(f"Background YSD refresh error: {e}")
        finally:
            with _ysd_cache_lock:
                _ysd_cache["refreshing"] = False

    threading.Thread(target=_worker, daemon=True).start()

def _format_taabi_dev_address(dev: dict) -> str:
    if not dev:
        return ""
    addr = _strip_plus_code(dev.get("address") or "")
    city = str(dev.get("city") or "").strip()
    state = str(dev.get("state") or "").strip()
    if addr and "unnamed location" not in addr.lower():
        parts = [p.strip() for p in addr.split(",") if p.strip() and "unnamed location" not in p.lower()]
        if len(parts) > 3:
            parts = parts[-3:]
        if parts:
            return ", ".join(parts)
    clean_city = "" if "unnamed location" in city.lower() else city
    if clean_city and state:
        return f"{clean_city}, {state}"
    return clean_city or state

def reverse_geocode(lat, lng, fallback_dev: dict = None):
    if not lat or not lng:
        return _format_taabi_dev_address(fallback_dev)
    try:
        cache_key = (round(float(lat), 3), round(float(lng), 3))
    except (TypeError, ValueError):
        return _format_taabi_dev_address(fallback_dev)

    if cache_key in _geocode_cache:
        return _geocode_cache[cache_key]

    resolved = ""

    # 1. Google Maps Geocoding API (clean area, locality, district, state — no plus codes)
    if GOOGLE_MAPS_API_KEY:
        try:
            url = f"https://maps.googleapis.com/maps/api/geocode/json?latlng={lat},{lng}&key={GOOGLE_MAPS_API_KEY}"
            response = requests.get(url, timeout=5).json()
            if response.get('status') == 'OK' and response.get('results'):
                comps = response['results'][0].get('address_components') or []
                picked = []
                for wanted_type in (
                    'sublocality_level_1',
                    'locality',
                    'administrative_area_level_3',
                    'administrative_area_level_1',
                    'administrative_area_level_2',
                ):
                    for c in comps:
                        if wanted_type in (c.get('types') or []):
                            name = str(c.get('long_name') or '').strip()
                            if name and name not in picked and not re.match(r'^[A-Z0-9]{4,8}\+[A-Z0-9]{2,4}$', name):
                                picked.append(name)
                            break
                    if len(picked) >= 3:
                        break
                resolved = ", ".join(picked) if picked else _strip_plus_code(response['results'][0].get('formatted_address', ''))
            else:
                print(f"Google Maps Geocoding Error: {response.get('status')} - {response.get('error_message')}")
        except Exception as e:
            print(f"Google Maps Geocoding Exception: {e}")

    # 2. Fallback to Taabi's built-in area/city/state if available
    if not resolved and fallback_dev:
        resolved = _format_taabi_dev_address(fallback_dev)

    # 3. Fallback to BigDataCloud (free, fast, no API key needed)
    if not resolved:
        try:
            bdc_url = f"https://api.bigdatacloud.net/data/reverse-geocode-client?latitude={lat}&longitude={lng}&localityLanguage=en"
            bdc = requests.get(bdc_url, timeout=5).json()
            parts = []
            for k in ("locality", "city", "principalSubdivision"):
                val = str(bdc.get(k) or "").strip()
                if val and val not in parts:
                    parts.append(val)
            if parts:
                resolved = ", ".join(parts[:3])
        except Exception as e:
            print(f"BigDataCloud Geocoding Exception: {e}")

    # 4. Fallback to OpenStreetMap Nominatim
    if not resolved:
        try:
            nom_url = f"https://nominatim.openstreetmap.org/reverse?format=json&lat={lat}&lon={lng}"
            nom_res = requests.get(nom_url, headers={"User-Agent": "JFC-Logistics-Hub/1.0", "Accept-Language": "en"}, timeout=5).json()
            addr_obj = nom_res.get("address") or {}
            parts = []
            for k in ("suburb", "village", "town", "city", "state_district", "state"):
                val = str(addr_obj.get(k) or "").strip()
                if val and val not in parts:
                    parts.append(val)
            resolved = ", ".join(parts[:3]) if parts else (nom_res.get("display_name") or "")
        except Exception as e:
            print(f"Nominatim Geocoding Exception: {e}")

    if resolved:
        _geocode_cache[cache_key] = resolved
        return resolved
    return f"Lat: {lat}, Lng: {lng}"

def _parse_taabi_coord(val):
    try:
        if val is None or val == "":
            return None
        f = float(val)
        return f if f != 0.0 else None
    except (TypeError, ValueError):
        return None

def _extract_last4_digits(vehicle_number):
    digits = re.sub(r'\D', '', str(vehicle_number or ''))
    return digits[-4:] if len(digits) >= 4 else ""

def _find_in_bulk_map(bulk_map, vehicle_number):
    if not bulk_map or not vehicle_number:
        return None
    clean_vn = re.sub(r'[^A-Za-z0-9]', '', str(vehicle_number)).upper()
    if clean_vn in bulk_map:
        return bulk_map[clean_vn]
    for api_clean, data in bulk_map.items():
        if clean_vn and (clean_vn in api_clean or api_clean in clean_vn):
            return data
    db_last4 = _extract_last4_digits(vehicle_number)
    if db_last4:
        for api_clean, data in bulk_map.items():
            if _extract_last4_digits(api_clean) == db_last4:
                return data
    return None

def _taabi_graphql_post(query: str, variables: dict, timeout: int = 15):
    if not TAABI_API_KEY:
        print("TAABI ERROR: TAABI_API_KEY is missing in .env / environment variables.")
        return {}
    url = "https://dev-api-dtwin.taabi.ai/graphql"
    payload = {"query": query, "variables": variables}
    auth_header = TAABI_API_KEY if TAABI_API_KEY.lower().startswith("bearer ") else f"Bearer {TAABI_API_KEY}"
    headers = {"Content-Type": "application/json", "Authorization": auth_header}
    
    response = requests.post(url, json=payload, headers=headers, timeout=timeout)
    if response.status_code in (401, 403):
        headers["Authorization"] = TAABI_API_KEY.replace("Bearer ", "").replace("bearer ", "")
        response = requests.post(url, json=payload, headers=headers, timeout=timeout)
    try:
        return response.json()
    except ValueError:
        return {}

def get_taabi_live_data(vehicle_number):
    if not TAABI_API_KEY:
        return {"internal_id": vehicle_number, "speed": 0, "lat": None, "lng": None, "fuel_level": "N/A", "urea_level": "N/A", "status": "API Key Missing", "location": ""}

    query = "query getAllDeviceLocations($configs: Configs) { devices: getAllDeviceLocations(configs: $configs) { vehicleNumber, uniqueId, speed, haltStatus, latitude, longitude, fuelValueLtrs, adblue_level, address, city, state } }"
    try:
        resp_json = _taabi_graphql_post(query, {"configs": {}}, timeout=15)
        if resp_json.get("errors"):
            errs = resp_json.get("errors")
            print(f"Taabi Live Data GraphQL Errors ({vehicle_number}): {errs}")
            err_msg = str(errs[0].get("message", "Taabi API Error")) if isinstance(errs, list) and errs else str(errs)
            if "UNAUTHENTICATED" in err_msg.upper():
                return {"internal_id": vehicle_number, "speed": 0, "lat": None, "lng": None, "fuel_level": "N/A", "urea_level": "N/A", "status": "GPS Auth Error (Refresh Taabi Key)", "location": "", "error": err_msg}
        devices = (resp_json.get("data") or {}).get("devices") or []
        if not devices:
            print(f"Taabi Warning: 0 devices returned for {vehicle_number}. Raw response: {str(resp_json)[:300]}")

        db_clean = re.sub(r'[^A-Za-z0-9]', '', str(vehicle_number or "")).upper()
        db_last4 = _extract_last4_digits(vehicle_number)

        matched_dev = None
        for dev in devices:
            api_clean = re.sub(r'[^A-Za-z0-9]', '', str(dev.get('vehicleNumber') or dev.get('vehicle_number') or '')).upper()
            if db_clean and (db_clean == api_clean or db_clean in api_clean or api_clean in db_clean):
                matched_dev = dev
                break

        if not matched_dev and db_last4:
            for dev in devices:
                api_last4 = _extract_last4_digits(dev.get('vehicleNumber') or dev.get('vehicle_number') or '')
                if api_last4 and db_last4 == api_last4:
                    matched_dev = dev
                    break

        if matched_dev:
            lat = _parse_taabi_coord(matched_dev.get('latitude') if matched_dev.get('latitude') is not None else matched_dev.get('lat'))
            lng = _parse_taabi_coord(matched_dev.get('longitude') if matched_dev.get('longitude') is not None else matched_dev.get('lng'))
            has_coords = lat is not None and lng is not None and lat != 0.0 and lng != 0.0
            loc_str = reverse_geocode(lat, lng, matched_dev) if has_coords else _format_taabi_dev_address(matched_dev)
            return {
                "internal_id": matched_dev.get('uniqueId') or matched_dev.get('vehicleNumber') or matched_dev.get('vehicle_number') or vehicle_number,
                "speed": matched_dev.get('speed') or 0,
                "lat": lat if has_coords else None,
                "lng": lng if has_coords else None,
                "fuel_level": matched_dev.get('fuelValueLtrs') if matched_dev.get('fuelValueLtrs') is not None else 'N/A',
                "urea_level": matched_dev.get('adblue_level') if matched_dev.get('adblue_level') is not None else 'N/A',
                "status": "Halted" if matched_dev.get('haltStatus') else "Moving",
                "location": loc_str
            }
        print(f"Taabi Match Miss: {vehicle_number} not matched among {len(devices)} devices.")
        return {"internal_id": vehicle_number, "speed": 0, "lat": None, "lng": None, "fuel_level": "N/A", "urea_level": "N/A", "status": "Not Found", "location": ""}
    except Exception as e:
        print(f"Taabi Live Data Error ({vehicle_number}): {e}")
        return {"internal_id": vehicle_number, "speed": 0, "lat": None, "lng": None, "fuel_level": "N/A", "urea_level": "N/A", "status": "Offline", "location": ""}

def get_taabi_yesterday_distance(internal_device_id: str):
    if not TAABI_API_KEY or not internal_device_id:
        return 0
    try:
        ist = timezone(timedelta(hours=5, minutes=30))
        now_ist = datetime.now(ist)
        today_midnight = now_ist.replace(hour=0, minute=0, second=0, microsecond=0)
        yesterday_midnight = today_midnight - timedelta(days=1)
        
        from_time = int(yesterday_midnight.timestamp())
        to_time = int((today_midnight - timedelta(seconds=1)).timestamp())

        query = """query GetFuelDataV3($uniqueid: String!, $fromTime: Int!, $toTime: Int!, $timezone: String, $isEstimatedLoss: Boolean) {
            getFuelData: getFuelDataV3(uniqueid: $uniqueid, fromTime: $fromTime, toTime: $toTime, timezone: $timezone, isEstimatedLoss: $isEstimatedLoss) {
                distance
            }
        }"""
        
        variables = { 
            "uniqueid": str(internal_device_id).strip(), 
            "fromTime": from_time, 
            "toTime": to_time, 
            "timezone": "Asia/Kolkata", 
            "isEstimatedLoss": False 
        }
        resp_json = _taabi_graphql_post(query, variables, timeout=5)
        data = resp_json.get("data") or {}
        if data and data.get("getFuelData"):
            dist = float(data["getFuelData"].get("distance", 0) or 0)
            # Guard against raw lifetime odometer readings returned when daily delta is unavailable
            if 0 < dist <= 2500:
                return round(dist, 1)
        return 0
    except Exception as e:
        print(f"YSD Distance Error: {e}")
        return 0
        
def get_taabi_fuel_analytics(internal_device_id: str, start_date, end_date):
    if not TAABI_API_KEY or not internal_device_id:
        return {}
    try:
        if isinstance(start_date, datetime):
            from_time = int(start_date.timestamp())
        elif isinstance(start_date, date):
            from_time = int(datetime.combine(start_date, datetime.min.time()).timestamp())
        elif isinstance(start_date, str):
            from_time = int(datetime.strptime(start_date[:10], "%Y-%m-%d").timestamp())
        else:
            from_time = int(time.time()) - (86400 * 7)

        if end_date and isinstance(end_date, datetime):
            to_time = int(end_date.timestamp())
        elif end_date and isinstance(end_date, date):
            to_time = int(datetime.combine(end_date, datetime.max.time()).timestamp())
        elif end_date and isinstance(end_date, str):
            to_time = int(datetime.combine(datetime.strptime(end_date[:10], "%Y-%m-%d"), datetime.max.time()).timestamp())
        else:
            to_time = int(time.time())

        query = """query GetFuelDataV3($uniqueid: String!, $fromTime: Int!, $toTime: Int!, $timezone: String, $isEstimatedLoss: Boolean) {
            getFuelData: getFuelDataV3(uniqueid: $uniqueid, fromTime: $fromTime, toTime: $toTime, timezone: $timezone, isEstimatedLoss: $isEstimatedLoss) {
                fuelConsumed mileage distance refuelVolume pilfregeVolume noOfRefuels noOfPilfreges
                events { refuelEvents { alertvalue start_address eventstarttime } pilferageEvents { alertvalue start_address eventstarttime } }
            }
        }"""
        
        variables = { "uniqueid": str(internal_device_id).strip(), "fromTime": from_time, "toTime": to_time, "timezone": "Asia/Kolkata", "isEstimatedLoss": False }
        resp_json = _taabi_graphql_post(query, variables, timeout=10)
        if resp_json.get("errors"):
            print(f"Taabi Fuel Analytics GraphQL Errors ({internal_device_id}): {resp_json.get('errors')}")
        data = resp_json.get("data") or {}
        return data.get("getFuelData") if data.get("getFuelData") else {}
    except Exception as e:
        print(f"Taabi Fuel Analytics Error ({internal_device_id}): {e}")
        return {}
    
@app.get("/taabi/bulk")
def get_bulk_taabi():
    if not TAABI_API_KEY:
        return {}
    now_ts = time.time()
    with _bulk_taabi_lock:
        if _bulk_taabi_cache["data"] and (now_ts - _bulk_taabi_cache["ts"]) < _BULK_TAABI_TTL:
            return _bulk_taabi_cache["data"]

    query = """
    query getAllDeviceLocations($configs: Configs) {
        devices: getAllDeviceLocations(configs: $configs) {
            vehicleNumber
            uniqueId
            fuelValueLtrs
            speed
            haltStatus
            latitude
            longitude
            address
            city
            state
        }
    }
    """
    try:
        resp_json = _taabi_graphql_post(query, {"configs": {}}, timeout=12)
        if resp_json.get("errors"):
            print(f"Taabi Bulk GraphQL Errors: {resp_json.get('errors')}")
        devices = (resp_json.get("data") or {}).get("devices") or []
        fuel_map = {}

        def process_device(dev):
            raw_vn = dev.get('vehicleNumber') or dev.get('vehicle_number') or ''
            clean_vn = re.sub(r'[^A-Za-z0-9]', '', str(raw_vn)).upper()
            lat = _parse_taabi_coord(dev.get('latitude') if dev.get('latitude') is not None else dev.get('lat'))
            lng = _parse_taabi_coord(dev.get('longitude') if dev.get('longitude') is not None else dev.get('lng'))
            has_coords = lat is not None and lng is not None and lat != 0.0 and lng != 0.0
            loc_str = _format_taabi_dev_address(dev)
            if not loc_str and has_coords:
                loc_str = reverse_geocode(lat, lng, dev)
            if not loc_str:
                loc_str = "Location Unavailable"
            return clean_vn, {
                "internal_id": dev.get('uniqueId') or raw_vn or clean_vn,
                "fuel": dev.get('fuelValueLtrs', 'N/A'),
                "speed": dev.get('speed', 0),
                "status": "Halted" if dev.get('haltStatus') else "Moving",
                "lat": lat if has_coords else None,
                "lng": lng if has_coords else None,
                "location": loc_str 
            }

        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as executor:
            results = executor.map(process_device, devices)
            for clean_vn, data in results:
                fuel_map[clean_vn] = data

        if fuel_map:
            with _bulk_taabi_lock:
                _bulk_taabi_cache["ts"] = time.time()
                _bulk_taabi_cache["data"] = fuel_map

        return fuel_map
    except Exception as e:
        print(f"Taabi API Error: {e}")
        return _bulk_taabi_cache["data"] or {}
    
@app.get("/taabi/bulk-fuel-active")
def get_bulk_fuel_active():
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT vehicle_number, trip_start_date FROM trips WHERE actual_delivery_date IS NULL;")
    active_trips = cursor.fetchall()
    cursor.close()
    conn.close()

    bulk_live = get_bulk_taabi()
    results = {}
    
    def fetch_for_vehicle(vn, s_date):
        matched_live = _find_in_bulk_map(bulk_live, vn) or {}
        internal_id = matched_live.get("internal_id", vn)
        data = get_taabi_fuel_analytics(internal_id, s_date, None)
        if not isinstance(data, dict):
            data = {}
        ist = timezone(timedelta(hours=5, minutes=30))
        today_ist_str = datetime.now(ist).strftime("%Y-%m-%d")
        with _ysd_cache_lock:
            cached_val = _ysd_cache["data"].get(vn) if _ysd_cache.get("date") == today_ist_str else None
        data['yesterday_distance'] = cached_val if cached_val is not None else get_taabi_yesterday_distance(internal_id)
        return vn, data

    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as executor:
        futures = [executor.submit(fetch_for_vehicle, row[0], row[1]) for row in active_trips]
        for future in concurrent.futures.as_completed(futures):
            vn, data = future.result()
            clean_vn = re.sub(r'[^A-Za-z0-9]', '', str(vn)).upper()
            results[clean_vn] = data
    return results

# --- ASSETS (FLEET) ---
def _normalize_asset_compensation(comp_type: Optional[str], per_km_rate: Optional[float], mileage: Optional[float], fixed_salary: Optional[float]):
    ct = (comp_type or 'KM_4_5').strip()
    if ct == 'KM_4_5':
        return ct, 4.5, 5.5, 0.0
    if ct == 'KM_22_25':
        return ct, 22.25, 0.0, 0.0
    if ct == 'SALARY':
        return ct, 0.0, safe_float(mileage), safe_float(fixed_salary)
    return ct, safe_float(per_km_rate), safe_float(mileage), safe_float(fixed_salary)


def _normalize_fastag_tag(tag: Optional[str]) -> str:
    clean = str(tag or "").strip().upper()
    if clean in ("A", "ID"):
        return clean
    return ""


@app.get("/assets")
def get_all_assets():
    conn = get_db_connection(); cursor = conn.cursor()
    cursor.execute("SELECT * FROM assets;")
    assets = [dict(zip([d[0] for d in cursor.description], row)) for row in cursor.fetchall()]
    cursor.close(); conn.close()
    return assets

@app.post("/assets")
async def create_asset(
    request: Request,
    vehicle_number: str = Form(...), 
    driver_name: str = Form(...), 
    per_km_rate: float = Form(0.0), 
    compensation_type: str = Form('KM_4_5'), 
    mileage: float = Form(0.0), 
    fixed_salary: float = Form(0.0),
    fastag_tag: str = Form('')
):
    current_user = get_current_user(request)
    ct, rate_v, mile_v, sal_v = _normalize_asset_compensation(compensation_type, per_km_rate, mileage, fixed_salary)
    tag_v = _normalize_fastag_tag(fastag_tag)
    conn = get_db_connection(); cursor = conn.cursor()
    cursor.execute(
        "INSERT INTO assets (vehicle_number, driver_name, per_km_rate, current_status, compensation_type, mileage, fixed_salary, fastag_tag) VALUES (%s, %s, %s, 'Available', %s, %s, %s, %s);", 
        (vehicle_number.upper().strip(), driver_name, rate_v, ct, mile_v, sal_v, tag_v)
    )
    try:
        cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Asset Created", f"Added truck {vehicle_number.upper().strip()} ({ct}) assigned to {driver_name}", current_user))
    except Exception:
        cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Asset Created", f"Added truck {vehicle_number.upper().strip()} ({ct}) assigned to {driver_name}"))
    conn.commit(); cursor.close(); conn.close()
    return {"status": "Success"}

@app.put("/assets/{vehicle_no}")
def update_asset(vehicle_no: str, asset: AssetUpdate, request: Request):
    current_user = get_current_user(request)
    ct, rate_v, mile_v, sal_v = _normalize_asset_compensation(asset.compensation_type, asset.per_km_rate, asset.mileage, asset.fixed_salary)
    tag_param = _normalize_fastag_tag(asset.fastag_tag) if asset.fastag_tag is not None else None
    conn = get_db_connection(); cursor = conn.cursor()
    cursor.execute(
        "UPDATE assets SET driver_name = %s, per_km_rate = %s, current_status = %s, compensation_type = %s, mileage = %s, fixed_salary = %s, fastag_tag = COALESCE(%s, fastag_tag, '') WHERE vehicle_number = %s RETURNING vehicle_number;", 
        (asset.driver_name, rate_v, asset.current_status or 'Available', ct, mile_v, sal_v, tag_param, vehicle_no.upper().strip())
    )
    updated = cursor.fetchone()
    if not updated: 
        cursor.close(); conn.close()
        raise HTTPException(status_code=404, detail="Vehicle not found")
        
    try:
        cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Asset Updated", f"Updated truck {vehicle_no} profile", current_user))
    except Exception:
        cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Asset Updated", f"Updated truck {vehicle_no} profile"))
    conn.commit(); cursor.close(); conn.close()
    return {"status": "Updated", "vehicle_number": updated[0]}

@app.delete("/assets/{vehicle_number}")
def delete_asset(vehicle_number: str, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection(); cursor = conn.cursor()
    cursor.execute("UPDATE assets SET current_status = 'Archived' WHERE vehicle_number = %s RETURNING vehicle_number;", (vehicle_number.upper().strip(),))
    archived = cursor.fetchone()
    try:
        cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Asset Archived", f"Archived truck {vehicle_number}", current_user))
    except Exception:
        cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Asset Archived", f"Archived truck {vehicle_number}"))
    conn.commit(); cursor.close(); conn.close()
    return {"status": "Archived", "vehicle_number": archived[0]}

# --- TRIPS ---
@app.post("/trips")
def create_trip(trip: TripCreate, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT current_status FROM assets WHERE vehicle_number = %s", (trip.vehicle_number.upper().strip(),))
        status_row = cursor.fetchone()
        if status_row and status_row[0] == 'In-Transit':
            raise HTTPException(status_code=400, detail=f"Truck {trip.vehicle_number} is already In-Transit! Please complete its active trip before launching a new one.")

        cursor.execute(
            "INSERT INTO trips (vehicle_number, source_city, destination_city, party_name, owner_name, gta_name, lr_no, eway_bill, eway_bill_expiry, trip_start_date, lw, reported_date, unloading_date) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING trip_id;", 
            (trip.vehicle_number.upper().strip(), trip.source_city, trip.destination_city, trip.party_name, trip.owner_name, trip.gta_name, trip.lr_no, trip.eway_bill, trip.eway_bill_expiry, trip.trip_start_date, trip.lw, trip.reported_date, trip.unloading_date)
        )
        trip_id = cursor.fetchone()[0]
        date_str = (trip.trip_start_date if trip.trip_start_date else datetime.now().date()).strftime('%d%m%y')
        tracking_number = f"{trip.vehicle_number.upper().strip()}-{trip.party_name.replace(' ', '').upper() if trip.party_name else 'NOPARTY'}-{date_str}-{trip_id}"
        cursor.execute("UPDATE trips SET tracking_number = %s WHERE trip_id = %s", (tracking_number, trip_id))
        
        freight = trip.freight_amount or 0.0
        total_km = trip.total_km or 0.0
        fastag_est = total_km * 5.75
        
        cursor.execute("SELECT mileage FROM assets WHERE vehicle_number = %s;", (trip.vehicle_number.upper().strip(),))
        m_row = cursor.fetchone()
        mileage = float(m_row[0]) if m_row and m_row[0] else 5.5
        diesel_liters_needed = round(total_km / mileage, 2) if mileage > 0 else 0.0
        diesel_cost = round(diesel_liters_needed * 90.0, 2)
        
        cursor.execute("""
            INSERT INTO trip_finances (trip_id, freight_amount, gst, balance_payment, total_km, driver_advance, driver_remaining, driver_total, gst_enabled, fastag_estimate, diesel_liters_needed, diesel_cost, unloading_date) 
            VALUES (%s, %s, 0.0, %s, %s, %s, %s, %s, FALSE, %s, %s, %s, %s)
        """, (trip_id, freight, freight, total_km, total_km * 3.5, total_km * 1.0, total_km * 4.5, fastag_est, diesel_liters_needed, diesel_cost, trip.unloading_date))
        
        cursor.execute("UPDATE assets SET current_status = 'In-Transit' WHERE vehicle_number = %s;", (trip.vehicle_number.upper().strip(),))
        
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Trip Launched", f"Launched {tracking_number} ({trip.source_city} -> {trip.destination_city})", current_user))
        except Exception:
            cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Trip Launched", f"Launched {tracking_number} ({trip.source_city} -> {trip.destination_city})"))
        
        conn.commit()
        return {"message": "Trip launched", "tracking_number": tracking_number}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close()
        conn.close()

@app.put("/trips/{trip_id}")
def update_trip(trip_id: int, trip_data: dict, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        start_date = trip_data.get('trip_start_date') or None
        exp_date = trip_data.get('eway_bill_expiry') or None
        rep_date = trip_data.get('reported_date') or None
        unload_date = trip_data.get('unloading_date') or None
        
        new_km = safe_float(trip_data.get('total_km'))
        new_freight = safe_float(trip_data.get('freight_amount'))
        fastag_est = new_km * 5.75
        
        cursor.execute("""
            UPDATE trips 
            SET vehicle_number=%s, source_city=%s, destination_city=%s, party_name=%s, 
                owner_name=%s, gta_name=%s, lr_no=%s, eway_bill=%s, eway_bill_expiry=%s, 
                trip_start_date=%s, lw=%s, reported_date=%s, unloading_date=%s 
            WHERE trip_id=%s
        """, (
            trip_data.get('vehicle_number'), trip_data.get('source_city'), trip_data.get('destination_city'),
            trip_data.get('party_name'), trip_data.get('owner_name'), trip_data.get('gta_name'),
            trip_data.get('lr_no'), trip_data.get('eway_bill'), exp_date, start_date, trip_data.get('lw'),
            rep_date, unload_date, trip_id
        ))
        
        cursor.execute("SELECT advance_details, loading_charge, holding_charge, gst, tds, extra_deduction, include_loading_in_gst, include_holding_in_gst, gst_enabled FROM trip_finances WHERE trip_id = %s", (trip_id,))
        f_row = cursor.fetchone()
        if f_row:
            adv_details = json.loads(f_row[0]) if isinstance(f_row[0], str) else (f_row[0] or [])
            total_adv = sum(safe_float(a.get('amount')) for a in adv_details if isinstance(a, dict))
            loading = safe_float(f_row[1])
            holding = safe_float(f_row[2])
            gst_en = bool(f_row[8])
            
            taxable_base = new_freight + (loading if bool(f_row[6]) else 0) + (holding if bool(f_row[7]) else 0)
            new_gst = round(taxable_base * 0.18, 2) if gst_en else 0.0
            balance = (new_freight + loading + holding + new_gst) - (total_adv + safe_float(f_row[4]) + safe_float(f_row[5]))
            
            cursor.execute("SELECT a.mileage FROM trips t JOIN assets a ON t.vehicle_number = a.vehicle_number WHERE t.trip_id = %s", (trip_id,))
            m_row = cursor.fetchone()
            mileage = float(m_row[0]) if m_row and m_row[0] else 5.5
            diesel_req = round(new_km / mileage, 2) if mileage > 0 else 0.0
            diesel_cost = round(diesel_req * 90.0, 2)
            
            cursor.execute("""
                UPDATE trip_finances 
                SET freight_amount=%s, total_km=%s, gst=%s, balance_payment=%s, 
                    driver_advance=%s, driver_remaining=%s, driver_total=%s, 
                    diesel_liters_needed=%s, diesel_cost=%s, fastag_estimate=%s,
                    unloading_date=%s 
                WHERE trip_id=%s
            """, (new_freight, new_km, new_gst, balance, new_km*3.5, new_km*1.0, new_km*4.5, diesel_req, diesel_cost, fastag_est, unload_date, trip_id))
            
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Trip Updated", f"Modified parameters for Trip ID {trip_id}", current_user))
        except Exception:
            cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Trip Updated", f"Modified parameters for Trip ID {trip_id}"))
        conn.commit()
        return {"message": "Success"}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.put("/trips/{trip_id}/complete")
def complete_trip(trip_id: int, data: TripCompleteUpdate, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection(); cursor = conn.cursor()
    try:
        cursor.execute("""
            UPDATE trips 
            SET actual_delivery_date = %s, reported_date = %s, unloading_date = %s 
            WHERE trip_id = %s RETURNING vehicle_number;
        """, (data.actual_delivery_date, data.reported_date, data.unloading_date, trip_id))
        v_row = cursor.fetchone()
        if v_row: cursor.execute("UPDATE assets SET current_status = 'Available' WHERE vehicle_number = %s;", (v_row[0],))
        
        cursor.execute("SELECT advance_details, freight_amount, loading_charge, holding_charge, gst, tds, extra_deduction FROM trip_finances WHERE trip_id = %s", (trip_id,))
        row = cursor.fetchone()
        if row:
            adv_details = json.loads(row[0]) if isinstance(row[0], str) else (row[0] or [])
            if data.cleared_amount and safe_float(data.cleared_amount) > 0:
                adv_details.append({"date": (data.cleared_date or date.today()).isoformat(), "amount": safe_float(data.cleared_amount)})
            total_adv = sum(safe_float(a.get('amount')) for a in adv_details if isinstance(a, dict))
            balance = (safe_float(row[1]) + safe_float(row[2]) + safe_float(row[3]) + safe_float(row[4])) - (total_adv + safe_float(row[5]) + safe_float(row[6]))
            cursor.execute("""
                UPDATE trip_finances 
                SET pod_image_url=COALESCE(%s, pod_image_url), trip_unloaded=%s, pod_status=%s, 
                    pod_arrived_office_date=%s, pod_forwarded_client_date=%s, pod_received_client_date=%s, 
                    advance_details=%s, adv_amt=%s, balance_payment=%s, amount_cleared=%s,
                    unloading_date=%s 
                WHERE trip_id=%s;
            """, (data.pod_image_path, data.trip_unloaded, data.pod_status, data.pod_arrived_office_date, data.pod_forwarded_client_date, data.pod_received_client_date, json.dumps(adv_details), total_adv, balance, balance<=0, data.unloading_date, trip_id))
        
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Trip Completed", f"Delivered Trip {trip_id} (Unloaded: {data.unloading_date or data.actual_delivery_date})", current_user))
        except Exception:
            cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Trip Completed", f"Delivered Trip {trip_id}"))
        conn.commit(); return {"status": "Success"}
    except Exception as e:
        conn.rollback(); raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.put("/trips/{trip_id}/revert-active")
def revert_trip_to_active(trip_id: int, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT is_locked, tracking_number FROM trips WHERE trip_id = %s", (trip_id,))
        row = cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Trip not found.")
        if row[0]:
            raise HTTPException(status_code=400, detail="Cannot revert a permanently locked trip.")
            
        cursor.execute("""
            UPDATE trips 
            SET actual_delivery_date = NULL 
            WHERE trip_id = %s RETURNING vehicle_number;
        """, (trip_id,))
        v_row = cursor.fetchone()
        
        if v_row: 
            cursor.execute("UPDATE assets SET current_status = 'In-Transit' WHERE vehicle_number = %s;", (v_row[0],))
            
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Trip Reverted", f"Trip {row[1]} moved back to Active status", current_user))
        except Exception:
            pass
            
        conn.commit()
        return {"status": "Success", "message": "Trip reverted to active fleet."}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close()
        conn.close()

@app.put("/finances/{trip_id}/checklist")
def update_checklist(trip_id: int, data: ChecklistUpdate, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection(); cursor = conn.cursor()
    try:
        cursor.execute("UPDATE trips SET reported_date = %s, unloading_date = %s WHERE trip_id = %s;", (data.reported_date, data.unloading_date, trip_id))
        cursor.execute("SELECT advance_details, freight_amount, loading_charge, holding_charge, gst, tds, extra_deduction FROM trip_finances WHERE trip_id = %s", (trip_id,))
        row = cursor.fetchone()
        if row:
            adv_details = json.loads(row[0]) if isinstance(row[0], str) else (row[0] or [])
            if data.cleared_amount and safe_float(data.cleared_amount) > 0:
                adv_details.append({"date": (data.cleared_date or date.today()).isoformat(), "amount": safe_float(data.cleared_amount)})
            total_adv = sum(safe_float(a.get('amount')) for a in adv_details if isinstance(a, dict))
            balance = (safe_float(row[1]) + safe_float(row[2]) + safe_float(row[3]) + safe_float(row[4])) - (total_adv + safe_float(row[5]) + safe_float(row[6]))
            cursor.execute("""
                UPDATE trip_finances 
                SET trip_unloaded=%s, pod_status=%s, pod_arrived_office_date=%s, 
                    pod_forwarded_client_date=%s, pod_received_client_date=%s, 
                    advance_details=%s, adv_amt=%s, balance_payment=%s, amount_cleared=%s,
                    unloading_date=%s 
                WHERE trip_id=%s;
            """, (data.trip_unloaded, data.pod_status, data.pod_arrived_office_date, data.pod_forwarded_client_date, data.pod_received_client_date, json.dumps(adv_details), total_adv, balance, balance<=0, data.unloading_date, trip_id))
        
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Checklist Updated", f"Trip {trip_id} updated", current_user))
        except Exception:
            cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Checklist Updated", f"Trip {trip_id} updated"))
        conn.commit(); return {"status": "Success"}
    except Exception as e:
        conn.rollback(); raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.get("/trips/active")
def get_active_trips():
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM (
            SELECT DISTINCT ON (t.trip_id) t.*, a.driver_name, a.compensation_type, a.per_km_rate, a.mileage, a.fixed_salary,
                   f.freight_amount, f.adv_amt, f.balance_payment, f.total_km, 
                   f.diesel_liters_needed, f.fastag_estimate, f.driver_advance, 
                   f.driver_remaining, f.driver_total, f.driver_paid, f.driver_payment_date,
                   f.trip_unloaded, f.pod_status, f.pod_arrived_office_date, 
                   f.pod_forwarded_client_date, f.pod_received_client_date, f.amount_cleared,
                   f.advance_details, f.fastag_details, f.driver_hisaab_entries, f.loading_charge, f.holding_charge, 
                   f.gst, f.tds, f.extra_deduction, f.unloading_date AS finance_unloading_date
            FROM trips t 
            LEFT JOIN assets a ON t.vehicle_number = a.vehicle_number 
            LEFT JOIN trip_finances f ON t.trip_id = f.trip_id 
            WHERE t.actual_delivery_date IS NULL 
        ) sub
        ORDER BY trip_start_date DESC, trip_id DESC;
    """)
    cols = [d[0] for d in cursor.description]
    active_trips = [dict(zip(cols, row)) for row in cursor.fetchall()]
    cursor.close()
    conn.close()

    try:
        bulk_gps = get_bulk_taabi()
    except Exception:
        bulk_gps = {}

    ysd_map = {}
    if bulk_gps:
        ist = timezone(timedelta(hours=5, minutes=30))
        today_ist_str = datetime.now(ist).strftime("%Y-%m-%d")
        now_ts = time.time()
        unique_vns = list({t.get('vehicle_number', '') for t in active_trips if t.get('vehicle_number')})

        with _ysd_cache_lock:
            same_day = (_ysd_cache["date"] == today_ist_str)
            fresh = same_day and (now_ts - _ysd_cache["ts"]) < _YSD_CACHE_TTL
            ysd_map = dict(_ysd_cache["data"]) if same_day else {}

        missing_vns = [vn for vn in unique_vns if vn not in ysd_map]
        if not fresh or missing_vns:
            _trigger_ysd_refresh_async(missing_vns if fresh else unique_vns, bulk_gps, today_ist_str)

    for trip in active_trips:
        vn = trip.get('vehicle_number', '')
        gps_info = _find_in_bulk_map(bulk_gps, vn)
        if gps_info and gps_info.get("location") and gps_info.get("location") != "Location Unavailable":
            trip['tracking_location'] = gps_info["location"]
            trip['location_source'] = 'GPS'
        else:
            has_manual = bool((trip.get('tracking_location') or '').strip())
            trip['tracking_location'] = trip.get('tracking_location') or trip.get('source_city')
            trip['location_source'] = 'MANUAL' if has_manual else 'DEFAULT'

        taabi_ysd = ysd_map.get(vn)
        if taabi_ysd and float(taabi_ysd) > 0:
            trip['yesterday_km'] = str(taabi_ysd)
            trip['ysd_source'] = 'GPS'
        else:
            has_manual_ysd = bool(str(trip.get('yesterday_km') or '').strip())
            trip['yesterday_km'] = str(trip.get('yesterday_km') or '')
            trip['ysd_source'] = 'MANUAL' if has_manual_ysd else 'DEFAULT'

        trip['tracking_reason'] = trip.get('tracking_reason') or ''
        trip['tracking_status'] = trip.get('tracking_status') or 'RUNNING'
        enrich_trip_driver_advance(trip)

    return active_trips

@app.get("/trips/history")
def get_trip_history():
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM (
            SELECT DISTINCT ON (t.trip_id) t.*, a.driver_name, a.compensation_type, a.per_km_rate, a.mileage, a.fixed_salary,
                   f.freight_amount, f.adv_amt, f.balance_payment, f.total_km, 
                   f.diesel_liters_needed, f.fastag_estimate, f.driver_advance, 
                   f.driver_remaining, f.driver_total, f.driver_paid, f.driver_payment_date,
                   f.trip_unloaded, f.pod_status, f.pod_arrived_office_date, 
                   f.pod_forwarded_client_date, f.pod_received_client_date, f.amount_cleared,
                   f.advance_details, f.fastag_details, f.driver_hisaab_entries, f.loading_charge, f.holding_charge, 
                   f.gst, f.tds, f.extra_deduction, f.unloading_date AS finance_unloading_date
            FROM trips t 
            LEFT JOIN assets a ON t.vehicle_number = a.vehicle_number 
            LEFT JOIN trip_finances f ON t.trip_id = f.trip_id 
            WHERE t.actual_delivery_date IS NOT NULL 
        ) sub
        ORDER BY actual_delivery_date DESC, trip_id DESC;
    """)
    res = [dict(zip([d[0] for d in cursor.description], row)) for row in cursor.fetchall()]
    cursor.close()
    conn.close()

    try:
        bulk_gps = get_bulk_taabi()
    except Exception:
        bulk_gps = {}

    for trip in res:
        gps_info = _find_in_bulk_map(bulk_gps, trip.get('vehicle_number', ''))
        if gps_info and gps_info.get("location") and gps_info.get("location") != "Location Unavailable":
            trip['tracking_location'] = gps_info["location"]
            trip['location_source'] = 'GPS'
        else:
            has_manual = bool((trip.get('tracking_location') or '').strip())
            trip['tracking_location'] = trip.get('tracking_location') or trip.get('destination_city')
            trip['location_source'] = 'MANUAL' if has_manual else 'DEFAULT'
        trip['tracking_status'] = trip.get('tracking_status') or 'WAIT FOR LOAD'
        enrich_trip_driver_advance(trip)

    return res

@app.get("/trips/all")
def get_all_trips():
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM (
            SELECT DISTINCT ON (t.trip_id) t.*, a.driver_name, a.compensation_type, a.per_km_rate, a.mileage, a.fixed_salary,
                   f.total_km, f.freight_amount, f.balance_payment, f.pod_status AS finance_pod_status,
                   f.advance_details, f.fastag_details, f.driver_hisaab_entries, f.driver_advance, f.driver_remaining, f.driver_total,
                   f.driver_paid, f.driver_payment_date,
                   f.loading_charge, f.holding_charge, f.gst, f.tds, f.extra_deduction, f.adv_amt, f.diesel_liters_needed, f.fastag_estimate, f.bank_account, f.bill_no,
                   f.unloading_date AS finance_unloading_date
            FROM trips t 
            LEFT JOIN assets a ON t.vehicle_number = a.vehicle_number 
            LEFT JOIN trip_finances f ON t.trip_id = f.trip_id 
        ) sub
        ORDER BY trip_id DESC;
    """)
    cols = [d[0] for d in cursor.description]
    res = [enrich_trip_driver_advance(dict(zip(cols, row))) for row in cursor.fetchall()]
    cursor.close()
    conn.close()
    return res

@app.delete("/trips/{trip_id}")
def force_delete_trip(trip_id: int, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection(); cursor = conn.cursor()
    try:
        cursor.execute("DELETE FROM trip_finances WHERE trip_id = %s;", (trip_id,))
        cursor.execute("DELETE FROM trips WHERE trip_id = %s RETURNING vehicle_number;", (trip_id,))
        res = cursor.fetchone()
        if res: cursor.execute("UPDATE assets SET current_status = 'Available' WHERE vehicle_number = %s;", (res[0],))
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Trip Force Deleted", f"Permanently deleted Trip ID {trip_id}", current_user))
        except Exception:
            cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Trip Force Deleted", f"Permanently deleted Trip ID {trip_id}"))
        conn.commit(); return {"status": "Deleted"}
    except Exception as e:
        conn.rollback(); raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.put("/trips/{trip_id}/locked-edit")
def locked_edit_trip(trip_id: int, trip_data: dict, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT is_locked FROM trips WHERE trip_id = %s", (trip_id,))
        if cursor.fetchone()[0]: raise HTTPException(status_code=400, detail="Permanently locked.")
        
        start_date = trip_data.get('trip_start_date') or None
        exp_date = trip_data.get('eway_bill_expiry') or None
        rep_date = trip_data.get('reported_date') or None
        unload_date = trip_data.get('unloading_date') or None

        new_km = safe_float(trip_data.get('total_km'))
        new_freight = safe_float(trip_data.get('freight_amount'))
        fastag_est = new_km * 5.75

        cursor.execute("""
            UPDATE trips 
            SET vehicle_number=%s, source_city=%s, destination_city=%s, party_name=%s, 
                owner_name=%s, gta_name=%s, lr_no=%s, eway_bill=%s, eway_bill_expiry=%s, 
                trip_start_date=%s, lw=%s, reported_date=%s, unloading_date=%s, is_locked=TRUE 
            WHERE trip_id=%s
        """, (
            trip_data.get('vehicle_number'), trip_data.get('source_city'), trip_data.get('destination_city'),
            trip_data.get('party_name'), trip_data.get('owner_name'), trip_data.get('gta_name'),
            trip_data.get('lr_no'), trip_data.get('eway_bill'), exp_date, start_date, trip_data.get('lw'),
            rep_date, unload_date, trip_id
        ))
        
        cursor.execute("SELECT advance_details, loading_charge, holding_charge, gst, tds, extra_deduction, include_loading_in_gst, include_holding_in_gst, gst_enabled FROM trip_finances WHERE trip_id = %s", (trip_id,))
        f_row = cursor.fetchone()
        if f_row:
            adv_details = json.loads(f_row[0]) if isinstance(f_row[0], str) else (f_row[0] or [])
            total_adv = sum(safe_float(a.get('amount')) for a in adv_details if isinstance(a, dict))
            loading = safe_float(f_row[1])
            holding = safe_float(f_row[2])
            
            taxable = new_freight + (loading if bool(f_row[6]) else 0) + (holding if bool(f_row[7]) else 0)
            new_gst = round(taxable * 0.18, 2) if bool(f_row[8]) else 0.0
            balance = (new_freight + loading + holding + new_gst) - (total_adv + safe_float(f_row[4]) + safe_float(f_row[5]))
            
            cursor.execute("SELECT a.mileage FROM trips t JOIN assets a ON t.vehicle_number = a.vehicle_number WHERE t.trip_id = %s", (trip_id,))
            m_row = cursor.fetchone()
            mile = float(m_row[0]) if m_row and m_row[0] else 5.5
            diesel_req = round(new_km / mile, 2) if mile > 0 else 0.0
            diesel_cost = round(diesel_req * 90.0, 2)

            cursor.execute("""
                UPDATE trip_finances 
                SET freight_amount=%s, total_km=%s, gst=%s, balance_payment=%s, 
                    driver_advance=%s, driver_remaining=%s, driver_total=%s, 
                    diesel_liters_needed=%s, diesel_cost=%s, fastag_estimate=%s,
                    unloading_date=%s 
                WHERE trip_id=%s
            """, (new_freight, new_km, new_gst, balance, new_km*3.5, new_km*1.0, new_km*4.5, diesel_req, diesel_cost, fastag_est, unload_date, trip_id))
            
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Trip Locked Edit", f"Final edit locked on Trip {trip_id}", current_user))
        except Exception:
            cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Trip Locked Edit", f"Final edit locked on Trip {trip_id}"))
        conn.commit()
        return {"status": "Success"}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.on_event("startup")
def ensure_tracking_columns():
    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS tracking_location TEXT;")
        cursor.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS tracking_status VARCHAR(50) DEFAULT 'RUNNING';")
        cursor.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS yesterday_km VARCHAR(50);")
        cursor.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS tracking_reason TEXT;")
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS driver_hisaab_ledger (
                id SERIAL PRIMARY KEY,
                driver_name VARCHAR(120) NOT NULL,
                vehicle_number VARCHAR(32),
                entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
                entry_type VARCHAR(30) NOT NULL,
                direction VARCHAR(10) NOT NULL,
                amount NUMERIC(12, 2) NOT NULL DEFAULT 0.0,
                signed_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.0,
                trip_ids TEXT,
                reference_label VARCHAR(255),
                notes TEXT,
                is_normalized BOOLEAN NOT NULL DEFAULT FALSE,
                normalized_at TIMESTAMP,
                normalized_by VARCHAR(100),
                created_by VARCHAR(100) DEFAULT 'System',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)
        for alter_stmt in (
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS running_sheet_type VARCHAR(20);",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS final_km NUMERIC(12, 2) DEFAULT 0.0;",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS hsd_liters NUMERIC(12, 2) DEFAULT 0.0;",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS hsd_pump_amount NUMERIC(12, 2) DEFAULT 0.0;",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS driver_fuel_rate NUMERIC(10, 2) DEFAULT 0.0;",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS driver_fuel_amount NUMERIC(12, 2) DEFAULT 0.0;",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS fastag_total NUMERIC(12, 2) DEFAULT 0.0;",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS total_adv_paid NUMERIC(12, 2) DEFAULT 0.0;",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS others_misc_total NUMERIC(12, 2) DEFAULT 0.0;",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS mileage_bonus NUMERIC(12, 2) DEFAULT 0.0;",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS trip_salary NUMERIC(12, 2) DEFAULT 0.0;",
            "ALTER TABLE driver_hisaab_ledger ADD COLUMN IF NOT EXISTS calculation_snapshot TEXT;",
        ):
            cursor.execute(alter_stmt)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_driver_hisaab_ledger_driver ON driver_hisaab_ledger (driver_name);")
        for drv_alter_stmt in (
            "ALTER TABLE drivers ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;",
            "ALTER TABLE drivers ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'Active';",
            "ALTER TABLE drivers ADD COLUMN IF NOT EXISTS status_note TEXT DEFAULT '';",
            "ALTER TABLE drivers ADD COLUMN IF NOT EXISTS status_updated_at TIMESTAMP;",
            "ALTER TABLE assets ADD COLUMN IF NOT EXISTS fastag_tag VARCHAR(10) DEFAULT '';",
        ):
            cursor.execute(drv_alter_stmt)
        conn.commit()
        cursor.close()
        conn.close()
    except Exception as e:
        print(f"Startup column check error: {e}")

@app.put("/trips/{trip_id}/tracking")
def update_trip_tracking(trip_id: int, data: TrackingUpdate, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "UPDATE trips SET tracking_location = %s, tracking_status = %s, yesterday_km = %s, tracking_reason = %s WHERE trip_id = %s",
            (data.tracking_location, data.tracking_status, data.yesterday_km or "", data.tracking_reason or "", trip_id)
        )
        cursor.execute("SAVEPOINT log_sp")
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Tracking Updated", f"Trip {trip_id}: {data.tracking_location} ({data.tracking_status})", current_user))
            cursor.execute("RELEASE SAVEPOINT log_sp")
        except Exception:
            cursor.execute("ROLLBACK TO SAVEPOINT log_sp")
            try:
                cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Tracking Updated", f"Trip {trip_id}: {data.tracking_location} ({data.tracking_status})"))
            except Exception:
                cursor.execute("ROLLBACK TO SAVEPOINT log_sp")
        conn.commit()
        return {
            "status": "Success",
            "tracking_location": data.tracking_location,
            "tracking_status": data.tracking_status,
            "yesterday_km": data.yesterday_km or "",
            "tracking_reason": data.tracking_reason or ""
        }
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.get("/track/{trip_id:path}")
def get_track_data(trip_id: str):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT t.*, a.mileage, f.* 
        FROM trips t 
        LEFT JOIN assets a ON t.vehicle_number = a.vehicle_number
        LEFT JOIN trip_finances f ON t.trip_id = f.trip_id 
        WHERE t.tracking_number = %s;
    """, (trip_id,))
    row = cursor.fetchone()
    if not row: raise HTTPException(status_code=404, detail="Trip not found")
    res = dict(zip([d[0] for d in cursor.description], row))
    cursor.close(); conn.close()
    
    telemetry_data = get_taabi_live_data(res['vehicle_number'])
    internal_id = telemetry_data.get('internal_id', res['vehicle_number'])
    res['telemetry'] = telemetry_data
    
    fuel_data = get_taabi_fuel_analytics(internal_id, res['trip_start_date'], res.get('actual_delivery_date'))
    if not isinstance(fuel_data, dict):
        fuel_data = {}
    fuel_data['yesterday_distance'] = get_taabi_yesterday_distance(internal_id)
    res['fuel_analytics'] = fuel_data
    return enrich_trip_driver_advance(res)

@app.get("/trips/details/{trip_id}")
def get_trip_details(trip_id: int):
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT t.*, a.driver_name, a.compensation_type, a.per_km_rate, a.mileage, a.fixed_salary,
               f.freight_amount, f.adv_amt, f.balance_payment, f.total_km, 
               f.diesel_liters_needed, f.fastag_estimate, f.driver_advance, 
               f.driver_remaining, f.driver_total, f.driver_paid, f.driver_payment_date,
               f.advance_details, f.fastag_details, f.driver_hisaab_entries, f.finance_remarks,
               f.loading_charge, f.holding_charge, f.gst, f.tds, f.extra_deduction,
               f.gst_enabled, f.include_loading_in_gst, f.include_holding_in_gst, f.amount_cleared,
               f.bill_no, f.bank_account, f.unloading_date AS finance_unloading_date
        FROM trips t 
        LEFT JOIN assets a ON t.vehicle_number = a.vehicle_number
        LEFT JOIN trip_finances f ON t.trip_id = f.trip_id 
        WHERE t.trip_id = %s;
    """, (trip_id,))
    row = cursor.fetchone()
    if not row: 
        cursor.close()
        conn.close()
        raise HTTPException(status_code=404, detail="Trip not found")
    res = dict(zip([d[0] for d in cursor.description], row))

    card_advances = []
    try:
        cursor.execute("""
            SELECT id, transaction_date, employee_name, transaction_type, amount,
                   vehicle_number, trip_id, expense_category, recipient_name, raw_notes, source_file
            FROM employee_ledger
            WHERE trip_id = %s
              AND (
                  UPPER(COALESCE(source_file, '')) IN ('OMNI', 'I_FLEET', 'I-FLEET', 'IFLEET')
                  OR UPPER(COALESCE(source_file, '')) LIKE '%%OMNI%%'
                  OR UPPER(COALESCE(source_file, '')) LIKE '%%FLEET%%'
              )
              AND UPPER(COALESCE(transaction_type, '')) = 'DISBURSED'
            ORDER BY transaction_date ASC, id ASC;
        """, (trip_id,))
        l_cols = [d[0] for d in cursor.description]
        for l_row in cursor.fetchall():
            item = dict(zip(l_cols, l_row))
            if item.get("transaction_date") is not None:
                item["transaction_date"] = str(item["transaction_date"])[:10]
            item["amount"] = safe_float(item.get("amount"))
            card_advances.append(item)
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
    res['card_advances'] = card_advances

    cursor.close()
    conn.close()
    
    telemetry_data = get_taabi_live_data(res['vehicle_number'])
    internal_id = telemetry_data.get('internal_id', res['vehicle_number'])
    res['telemetry'] = telemetry_data
    
    fuel_data = get_taabi_fuel_analytics(internal_id, res['trip_start_date'], res.get('actual_delivery_date'))
    if not isinstance(fuel_data, dict):
        fuel_data = {}
    fuel_data['yesterday_distance'] = get_taabi_yesterday_distance(internal_id)
    res['fuel_analytics'] = fuel_data
    return enrich_trip_driver_advance(res)

def find_duplicate_bill_no(cursor, bill_no: str, exclude_trip_id: Optional[int] = None):
    clean_bill = str(bill_no or '').strip()
    if not clean_bill:
        return None
    cursor.execute("""
        SELECT f.trip_id, t.tracking_number, t.vehicle_number
        FROM trip_finances f
        LEFT JOIN trips t ON f.trip_id = t.trip_id
        WHERE TRIM(COALESCE(f.bill_no, '')) != ''
          AND LOWER(TRIM(f.bill_no)) = LOWER(%s)
          AND (%s IS NULL OR f.trip_id != %s)
        LIMIT 1;
    """, (clean_bill, exclude_trip_id, exclude_trip_id))
    return cursor.fetchone()

@app.get("/finances/check-bill-no")
def check_bill_no(bill_no: str = "", trip_id: Optional[int] = None):
    clean_bill = str(bill_no or '').strip()
    if not clean_bill:
        return {"exists": False}
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        dup = find_duplicate_bill_no(cursor, clean_bill, exclude_trip_id=trip_id)
        if dup:
            trip_ref = dup[1] or f"Trip #{dup[0]}"
            return {
                "exists": True,
                "trip_id": dup[0],
                "tracking_number": dup[1],
                "vehicle_number": dup[2],
                "message": f"Bill number '{clean_bill}' already exists (used in {trip_ref})."
            }
        return {"exists": False}
    finally:
        cursor.close()
        conn.close()

@app.put("/finances/{trip_id}/bill-no")
def update_bill_no(trip_id: int, data: dict, request: Request):
    current_user = get_current_user(request)
    clean_bill = str(data.get('bill_no') or '').strip()
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        dup = find_duplicate_bill_no(cursor, clean_bill, exclude_trip_id=trip_id)
        if dup:
            trip_ref = dup[1] or f"Trip #{dup[0]}"
            raise HTTPException(status_code=400, detail=f"Bill number '{clean_bill}' already exists (used in {trip_ref}).")

        cursor.execute("UPDATE trip_finances SET bill_no = %s WHERE trip_id = %s RETURNING trip_id;", (clean_bill, trip_id))
        if not cursor.fetchone():
            raise HTTPException(status_code=404, detail="Trip finance record not found")

        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Bill Number Updated", f"Trip {trip_id} bill_no set to '{clean_bill or 'BLANK'}'", current_user))
        except Exception:
            cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Bill Number Updated", f"Trip {trip_id} bill_no set to '{clean_bill or 'BLANK'}'"))

        conn.commit()
        return {"status": "Success", "bill_no": clean_bill}
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close()
        conn.close()

@app.post("/finances/calculate")
def calculate_finance(data: dict, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        trip_id = data.get('trip_id')
        clean_bill = str(data.get('bill_no') or '').strip()
        dup = find_duplicate_bill_no(cursor, clean_bill, exclude_trip_id=trip_id)
        if dup:
            trip_ref = dup[1] or f"Trip #{dup[0]}"
            raise HTTPException(status_code=400, detail=f"Bill number '{clean_bill}' already exists (used in {trip_ref}).")

        freight = safe_float(data.get('freight_amount'))
        tds = safe_float(data.get('tds'))
        loading = safe_float(data.get('loading_charge'))
        holding = safe_float(data.get('holding_charge'))
        extra = safe_float(data.get('extra_deduction'))
        gst_en = bool(data.get('gst_enabled', False))
        
        taxable_base = freight + (loading if bool(data.get('include_loading_in_gst', False)) else 0) + (holding if bool(data.get('include_holding_in_gst', False)) else 0)
        gst = round(taxable_base * 0.18, 2) if gst_en else 0.0
        
        advances = data.get('advance_details', [])
        total_adv = sum(safe_float(a.get('amount')) for a in advances if isinstance(a, dict))
        fastag_det = data.get('fastag_details', [])
        balance = (freight + loading + holding + gst) - (total_adv + tds + extra)
        total_km = safe_float(data.get('total_km'))
        
        cursor.execute("SELECT a.mileage, t.vehicle_number FROM trips t LEFT JOIN assets a ON t.vehicle_number = a.vehicle_number WHERE t.trip_id = %s;", (trip_id,))
        m_row = cursor.fetchone()
        mile = float(m_row[0]) if m_row and m_row[0] else 5.5
        vehicle_no = str(m_row[1]).strip() if m_row and m_row[1] else "0000"
        
        passed_diesel = data.get('diesel_liters_needed')
        diesel_needed = safe_float(passed_diesel) if passed_diesel not in [None, ''] else (round(total_km / mile, 2) if mile > 0 else 0)
        passed_fastag = data.get('fastag_estimate')
        fastag_est = safe_float(passed_fastag) if passed_fastag not in [None, ''] else (total_km * 5.75)
        
        cursor.execute("""
            UPDATE trip_finances 
            SET freight_amount=%s, adv_amt=%s, tds=%s, balance_payment=%s, finance_remarks=%s, 
                loading_charge=%s, gst=%s, holding_charge=%s, extra_deduction=%s, total_km=%s, 
                driver_advance=%s, driver_remaining=%s, driver_total=%s, advance_details=%s, 
                fastag_details=%s, fastag_estimate=%s, bill_no=%s, diesel_liters_needed=%s, 
                bank_account=%s, gst_enabled=%s, include_loading_in_gst=%s, include_holding_in_gst=%s 
            WHERE trip_id=%s
        """, (
            freight, total_adv, tds, balance, data.get('finance_remarks', ''), 
            loading, gst, holding, extra, total_km, 
            total_km * 3.5, total_km * 1.0, total_km * 4.5, 
            json.dumps(advances), json.dumps(fastag_det), fastag_est, 
            clean_bill, diesel_needed, data.get('bank_account', ''), 
            gst_en, bool(data.get('include_loading_in_gst', False)), bool(data.get('include_holding_in_gst', False)), 
            trip_id
        ))
        
        last_4 = vehicle_no[-4:] if len(vehicle_no) >= 4 else vehicle_no
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Finance Edited", f"Ledger updated for Truck {last_4}. Balance: ₹{balance}", current_user))
        except Exception:
            cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Finance Edited", f"Ledger updated for Truck {last_4}"))
        
        conn.commit()
        return {"status": "Success"}
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.put("/finances/{trip_id}/pod")
def update_pod(trip_id: int, data: PODUpdate, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection(); cursor = conn.cursor()
    cursor.execute("UPDATE trip_finances SET pod_status=%s, pod_arrived_office_date=%s, pod_forwarded_client_date=%s, pod_received_client_date=%s WHERE trip_id=%s;", (data.pod_status, data.pod_arrived_office_date, data.pod_forwarded_client_date, data.pod_received_client_date, trip_id))
    try:
        cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("POD Status Updated", f"Trip {trip_id} POD set to {data.pod_status}", current_user))
    except Exception:
        cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("POD Status Updated", f"Trip {trip_id} POD set to {data.pod_status}"))
    conn.commit(); cursor.close(); conn.close()
    return {"status": "Success"}

@app.post("/upload-pod")
async def upload_pod(file: UploadFile = File(...)):
    path = f"uploads/{file.filename}"
    with open(path, "wb") as buffer: shutil.copyfileobj(file.file, buffer)
    return {"path": path}

@app.get("/owners")
def get_owner_list():
    conn = get_db_connection(); cursor = conn.cursor()
    cursor.execute("SELECT DISTINCT owner_name FROM trips WHERE owner_name IS NOT NULL AND owner_name != '';")
    res = [row[0] for row in cursor.fetchall()]; cursor.close(); conn.close(); return res

@app.get("/parties")
def get_party_list():
    conn = get_db_connection(); cursor = conn.cursor()
    cursor.execute("SELECT name FROM parties UNION SELECT DISTINCT party_name FROM trips WHERE party_name IS NOT NULL;")
    res = [row[0] for row in cursor.fetchall()]; cursor.close(); conn.close(); return res

def _normalize_driver_row(drv: dict) -> dict:
    raw_active = drv.get("is_active")
    raw_status = str(drv.get("status") or "").strip()
    is_active = (raw_active is not False) and (raw_status.lower() != "inactive")
    drv["is_active"] = bool(is_active)
    drv["status"] = "Active" if is_active else "Inactive"
    drv["status_note"] = drv.get("status_note") or ""
    return drv

@app.get("/drivers")
def get_all_drivers(active_only: bool = False):
    conn = get_db_connection(); cursor = conn.cursor()
    if active_only:
        cursor.execute("""
            SELECT * FROM drivers
            WHERE COALESCE(is_active, TRUE) = TRUE
              AND LOWER(COALESCE(status, 'Active')) != 'inactive'
            ORDER BY name ASC, driver_id ASC;
        """)
    else:
        cursor.execute("""
            SELECT * FROM drivers
            ORDER BY COALESCE(is_active, TRUE) DESC, name ASC, driver_id ASC;
        """)
    cols = [d[0] for d in cursor.description]
    res = [_normalize_driver_row(dict(zip(cols, row))) for row in cursor.fetchall()]
    cursor.close(); conn.close()
    return res

@app.post("/drivers")
def add_driver(driver: DriverCreate, request: Request):
    current_user = get_current_user(request)
    is_active = True if driver.is_active is None else bool(driver.is_active)
    if str(driver.status or "").strip().lower() == "inactive":
        is_active = False
    status_label = "Active" if is_active else "Inactive"
    status_note = (driver.status_note or "").strip()
    conn = get_db_connection(); cursor = conn.cursor()
    try:
        cursor.execute(
            """
            INSERT INTO drivers (name, dl_number, aadhaar_number, mobile_number, dl_expiry_date, is_active, status, status_note, status_updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP);
            """,
            (driver.name, driver.dl_number, driver.aadhaar_number, driver.mobile_number, driver.dl_expiry_date, is_active, status_label, status_note)
        )
        cursor.execute("SAVEPOINT log_sp")
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Driver Registered", f"Added driver {driver.name} ({status_label})", current_user))
            cursor.execute("RELEASE SAVEPOINT log_sp")
        except Exception:
            cursor.execute("ROLLBACK TO SAVEPOINT log_sp")
            try:
                cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Driver Registered", f"Added driver {driver.name} ({status_label})"))
            except Exception:
                cursor.execute("ROLLBACK TO SAVEPOINT log_sp")
        conn.commit(); return {"status": "Success"}
    except errors.UniqueViolation:
        conn.rollback(); raise HTTPException(status_code=400, detail="Driver with this identifier already registered.")
    finally: cursor.close(); conn.close()

@app.put("/drivers/{driver_id}")
def update_driver(driver_id: int, driver: DriverUpdate, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        status_param = None
        active_param = driver.is_active
        if driver.is_active is not None:
            status_param = "Active" if driver.is_active else "Inactive"
        elif driver.status is not None:
            clean_st = str(driver.status).strip().lower()
            if clean_st == "inactive":
                active_param = False
                status_param = "Inactive"
            elif clean_st == "active":
                active_param = True
                status_param = "Active"
        note_param = driver.status_note.strip() if driver.status_note is not None else None

        cursor.execute("""
            UPDATE drivers
            SET name = %s,
                dl_number = %s,
                aadhaar_number = %s,
                mobile_number = %s,
                dl_expiry_date = %s,
                is_active = COALESCE(%s, is_active, TRUE),
                status = COALESCE(%s, status, 'Active'),
                status_note = COALESCE(%s, status_note, ''),
                status_updated_at = CASE WHEN CAST(%s AS BOOLEAN) IS NOT NULL THEN CURRENT_TIMESTAMP ELSE status_updated_at END
            WHERE driver_id = %s RETURNING driver_id;
        """, (
            driver.name, driver.dl_number, driver.aadhaar_number, driver.mobile_number, driver.dl_expiry_date,
            active_param, status_param, note_param, active_param, driver_id
        ))
        updated = cursor.fetchone()
        if not updated: raise HTTPException(status_code=404, detail="Driver not found")
        cursor.execute("SAVEPOINT log_sp")
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Driver Updated", f"Modified driver {driver.name}", current_user))
            cursor.execute("RELEASE SAVEPOINT log_sp")
        except Exception:
            cursor.execute("ROLLBACK TO SAVEPOINT log_sp")
            try:
                cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Driver Updated", f"Modified driver {driver.name}"))
            except Exception:
                cursor.execute("ROLLBACK TO SAVEPOINT log_sp")
        conn.commit(); return {"status": "Success"}
    except HTTPException:
        conn.rollback(); raise
    except Exception as e:
        conn.rollback(); raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.patch("/drivers/{driver_id}/status")
@app.put("/drivers/{driver_id}/status")
def toggle_driver_active_status(driver_id: int, data: DriverStatusUpdate, request: Request):
    """Toggle driver Active/Inactive status without deleting DL info, trips, or ledger history."""
    current_user = get_current_user(request)
    is_active = bool(data.is_active)
    new_status = "Active" if is_active else "Inactive"
    note_param = data.status_note.strip() if data.status_note is not None else None
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("""
            UPDATE drivers
            SET is_active = %s,
                status = %s,
                status_note = COALESCE(%s, status_note, ''),
                status_updated_at = CURRENT_TIMESTAMP
            WHERE driver_id = %s
            RETURNING *;
        """, (is_active, new_status, note_param, driver_id))
        row = cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Driver not found")
        cols = [d[0] for d in cursor.description]
        updated_driver = _normalize_driver_row(dict(zip(cols, row)))

        detail_msg = f"Marked driver {updated_driver.get('name', driver_id)} (ID {driver_id}) as {new_status}"
        if note_param:
            detail_msg += f" - {note_param}"
        cursor.execute("SAVEPOINT log_sp")
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Driver Status Updated", detail_msg, current_user))
            cursor.execute("RELEASE SAVEPOINT log_sp")
        except Exception:
            cursor.execute("ROLLBACK TO SAVEPOINT log_sp")
            try:
                cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Driver Status Updated", detail_msg))
            except Exception:
                cursor.execute("ROLLBACK TO SAVEPOINT log_sp")
        conn.commit()
        return {"status": "Success", "driver": updated_driver}
    except HTTPException:
        conn.rollback(); raise
    except Exception as e:
        conn.rollback(); raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.get("/drivers/expiring-licenses")
def get_expiring_licenses(include_inactive: bool = False):
    conn = get_db_connection(); cursor = conn.cursor()
    if include_inactive:
        cursor.execute("SELECT * FROM drivers ORDER BY name ASC;")
    else:
        cursor.execute("""
            SELECT * FROM drivers
            WHERE COALESCE(is_active, TRUE) = TRUE
              AND LOWER(COALESCE(status, 'Active')) != 'inactive'
            ORDER BY name ASC;
        """)
    cols = [d[0] for d in cursor.description]
    drivers = [_normalize_driver_row(dict(zip(cols, row))) for row in cursor.fetchall()]
    cursor.close(); conn.close()
    expiring = []
    thresh = date.today() + timedelta(days=30)
    for drv in drivers:
        if not include_inactive and not drv.get("is_active", True):
            continue
        if drv.get("dl_expiry_date"):
            exp_d = date.fromisoformat(str(drv["dl_expiry_date"])[:10])
            if exp_d <= thresh:
                expiring.append({
                    "driver_id": drv.get("driver_id"),
                    "name": drv["name"],
                    "dl_number": drv["dl_number"],
                    "dl_expiry_date": str(drv["dl_expiry_date"])[:10],
                    "mobile_number": drv.get("mobile_number"),
                    "is_active": drv.get("is_active", True),
                    "driver_status": drv.get("status", "Active"),
                    "status": "Expired" if exp_d < date.today() else "Expiring Soon",
                })
    return expiring

@app.get("/trips/truck/{vehicle_no}")
def get_trips_by_truck(vehicle_no: str):
    conn = get_db_connection(); cursor = conn.cursor()
    cursor.execute("""
        SELECT t.*, a.driver_name, a.compensation_type, a.per_km_rate, a.mileage, a.fixed_salary,
               f.freight_amount, f.adv_amt, f.balance_payment, f.total_km,
               f.loading_charge, f.holding_charge, f.gst, f.tds, f.extra_deduction,
               f.advance_details, f.amount_cleared, f.pod_received_client_date,
               f.bill_no, f.bank_account,
               f.driver_advance, f.driver_remaining, f.driver_total, f.driver_paid,
               f.driver_payment_date, f.driver_hisaab_entries
        FROM trips t 
        LEFT JOIN assets a ON t.vehicle_number = a.vehicle_number
        LEFT JOIN trip_finances f ON t.trip_id = f.trip_id
        WHERE t.vehicle_number = %s
        ORDER BY t.trip_start_date DESC, t.trip_id DESC;
    """, (vehicle_no.upper().strip(),))
    cols = [d[0] for d in cursor.description]
    res = [enrich_trip_driver_advance(dict(zip(cols, row))) for row in cursor.fetchall()]
    cursor.close(); conn.close()
    return res

@app.get("/trips/by-party/{party_name}")
def get_trips_by_party(party_name: str):
    conn = get_db_connection(); cursor = conn.cursor()
    cursor.execute("""
        SELECT t.*, f.freight_amount, f.adv_amt, f.balance_payment, f.total_km
        FROM trips t 
        LEFT JOIN trip_finances f ON t.trip_id = f.trip_id
        WHERE t.party_name = %s 
        ORDER BY t.trip_start_date DESC;
    """, (party_name,))
    cols = [d[0] for d in cursor.description]
    res = [dict(zip(cols, row)) for row in cursor.fetchall()]
    cursor.close(); conn.close()
    return res

@app.get("/trips/by-driver/{driver_name}")
def get_trips_by_driver(driver_name: str):
    conn = get_db_connection(); cursor = conn.cursor()
    cursor.execute("""
        SELECT t.*, f.total_km, f.driver_advance, f.driver_remaining, f.driver_total, f.driver_paid, f.driver_payment_date, f.driver_hisaab_entries, f.diesel_liters_needed, f.diesel_cost,
               a.driver_name, a.compensation_type, a.per_km_rate, a.mileage, a.fixed_salary
        FROM trips t 
        JOIN assets a ON t.vehicle_number = a.vehicle_number 
        LEFT JOIN trip_finances f ON t.trip_id = f.trip_id
        WHERE a.driver_name = %s 
        ORDER BY t.trip_start_date DESC;
    """, (driver_name,))
    cols = [d[0] for d in cursor.description]
    res = [enrich_trip_driver_advance(dict(zip(cols, row))) for row in cursor.fetchall()]
    cursor.close(); conn.close()
    return res

@app.post("/finances/settle-driver")
def settle_driver_payment(data: DriverSettleUpdate, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection(); cursor = conn.cursor()
    try:
        cursor.execute("UPDATE trip_finances SET driver_paid = TRUE, driver_payment_date = %s WHERE trip_id = %s;", (data.payment_date, data.trip_id))
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Driver Settled", f"Marked driver payment settled for Trip {data.trip_id}", current_user))
        except Exception:
            cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Driver Settled", f"Marked driver payment settled for Trip {data.trip_id}"))
        conn.commit(); return {"status": "Success"}
    except Exception as e:
        conn.rollback(); raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.get("/logs")
def get_system_logs():
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("""
            SELECT id, action, details, username, 
                   TO_CHAR((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'DD/MM/YYYY, HH12:MI:SS AM') AS formatted_time
            FROM activity_logs 
            ORDER BY created_at DESC 
            LIMIT 50;
        """)
        cols = [d[0] for d in cursor.description]
        return [dict(zip(cols, row)) for row in cursor.fetchall()]
    except Exception:
        try:
            cursor.execute("""
                SELECT id, action, details, 
                       TO_CHAR((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'DD/MM/YYYY, HH12:MI:SS AM') AS formatted_time
                FROM activity_logs 
                ORDER BY created_at DESC 
                LIMIT 50;
            """)
            cols = [d[0] for d in cursor.description]
            return [dict(zip(cols, row)) for row in cursor.fetchall()]
        except Exception:
            return []
    finally:
        cursor.close(); conn.close()

@app.get("/trips/{trip_id}/driver-hisaab")
def get_driver_hisaab(trip_id: int):
    conn = get_db_connection(); cursor = conn.cursor()
    try:
        cursor.execute("SELECT driver_hisaab_entries FROM trip_finances WHERE trip_id = %s;", (trip_id,))
        row = cursor.fetchone()
        if not row: return []
        entries = row[0]
        if isinstance(entries, str): entries = json.loads(entries)
        return entries or []
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.post("/trips/{trip_id}/driver-hisaab")
def add_driver_hisaab(trip_id: int, item: DriverHisaabItem, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection(); cursor = conn.cursor()
    try:
        cursor.execute("SELECT driver_hisaab_entries FROM trip_finances WHERE trip_id = %s;", (trip_id,))
        row = cursor.fetchone()
        if not row: raise HTTPException(status_code=404, detail="Trip finances not found")
        
        entries = row[0]
        if isinstance(entries, str): entries = json.loads(entries)
        if not isinstance(entries, list): entries = []
            
        new_entry = {
            "amount": item.amount, "date": item.date, "category": item.category,
            "liters": item.liters if item.category == "Diesel" else 0.0,
            "place": item.place, "reason": item.reason, "employee": item.employee or ""
        }
        entries.append(new_entry)
        cursor.execute("UPDATE trip_finances SET driver_hisaab_entries = %s WHERE trip_id = %s;", (json.dumps(entries), trip_id))
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Hisaab Added", f"Trip {trip_id}: Logged {item.category} of ₹{item.amount}", current_user))
        except Exception:
            cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Hisaab Added", f"Trip {trip_id}: Logged {item.category} of ₹{item.amount}"))
        conn.commit(); return {"status": "Success", "entries": entries}
    except Exception as e:
        conn.rollback(); raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

@app.delete("/trips/{trip_id}/driver-hisaab/{index}")
def delete_driver_hisaab(trip_id: int, index: int, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection(); cursor = conn.cursor()
    try:
        cursor.execute("SELECT driver_hisaab_entries FROM trip_finances WHERE trip_id = %s;", (trip_id,))
        row = cursor.fetchone()
        if not row: raise HTTPException(status_code=404, detail="Trip finances not found")
        
        entries = row[0]
        if isinstance(entries, str): entries = json.loads(entries)
        if not isinstance(entries, list): entries = []
            
        if 0 <= index < len(entries):
            removed = entries.pop(index)
            cursor.execute("UPDATE trip_finances SET driver_hisaab_entries = %s WHERE trip_id = %s;", (json.dumps(entries), trip_id))
            try:
                cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Hisaab Removed", f"Trip {trip_id}: Deleted entry of ₹{removed.get('amount', 0)}", current_user))
            except Exception:
                cursor.execute("INSERT INTO activity_logs (action, details) VALUES (%s, %s)", ("Hisaab Removed", f"Trip {trip_id}: Deleted entry"))
            conn.commit(); return {"status": "Success", "entries": entries}
        else:
            raise HTTPException(status_code=400, detail="Invalid entry index")
    except Exception as e:
        conn.rollback(); raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close(); conn.close()

# --- EMPLOYEE DIRECTORY & LEDGER ENDPOINTS ---
@app.get("/employees")
def get_employees():
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT id, name, role, phone, is_active FROM employees ORDER BY id ASC;")
        cols = [d[0] for d in cursor.description]
        return [dict(zip(cols, row)) for row in cursor.fetchall()]
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close()
        conn.close()

@app.post("/employees")
def add_employee(data: dict, request: Request):
    current_user = get_current_user(request)
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "INSERT INTO employees (name, role, phone) VALUES (%s, %s, %s) RETURNING id;",
            (data.get("name"), data.get("role", "Employee"), data.get("phone", ""))
        )
        new_id = cursor.fetchone()[0]
        try:
            cursor.execute("INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)", ("Employee Added", f"Added staff {data.get('name')}", current_user))
        except Exception:
            pass
        conn.commit()
        return {"status": "Success", "id": new_id}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close()
        conn.close()

@app.get("/employees/ledger-summary")
def get_employee_ledger_summary(month: Optional[str] = None):
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        month_filter = "AND TO_CHAR(transaction_date, 'YYYY-MM') = %s" if month else ""
        params = [month] if month else []

        query = f"""
            SELECT 
                employee_name,
                COALESCE(SUM(CASE WHEN transaction_type = 'LOADED' THEN amount ELSE 0 END), 0) AS total_loaded,
                COALESCE(SUM(CASE WHEN transaction_type = 'DISBURSED' THEN amount ELSE 0 END), 0) AS total_disbursed,
                COALESCE(SUM(CASE WHEN transaction_type = 'RETURNED' THEN amount ELSE 0 END), 0) AS total_returned
            FROM employee_ledger
            WHERE 1=1 {month_filter}
            GROUP BY employee_name
            ORDER BY total_disbursed DESC;
        """
        cursor.execute(query, tuple(params))
        summary = []
        for row in cursor.fetchall():
            emp, loaded, disbursed, returned = row
            net_given = float(loaded) - float(returned)
            remaining_float = net_given - float(disbursed)
            summary.append({
                "employee_name": emp,
                "total_loaded": float(loaded),
                "total_returned": float(returned),
                "net_given": net_given,
                "total_disbursed": float(disbursed),
                "remaining_float": remaining_float
            })
        return summary
    except Exception:
        return []
    finally:
        cursor.close()
        conn.close()

@app.get("/employees/ledger-entries")
def get_employee_ledger_entries(employee: Optional[str] = None, month: Optional[str] = None, date_str: Optional[str] = None):
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        query = "SELECT * FROM employee_ledger WHERE 1=1"
        params = []
        if employee and employee != 'All':
            query += " AND employee_name = %s"
            params.append(employee)
        if date_str:
            query += " AND transaction_date = %s"
            params.append(date_str)
        elif month:
            query += " AND TO_CHAR(transaction_date, 'YYYY-MM') = %s"
            params.append(month)

        query += " ORDER BY transaction_date DESC, id DESC;"
        cursor.execute(query, tuple(params))
        cols = [d[0] for d in cursor.description]
        return [dict(zip(cols, row)) for row in cursor.fetchall()]
    except Exception:
        return []
    finally:
        cursor.close()
        conn.close()

# --- VEHICLE-WISE FREIGHT LEDGER (.XLSX) BUILDER & EXPORT ---
def _parse_excel_date(val):
    if val is None or val == "":
        return None
    if isinstance(val, datetime):
        return val.date()
    if isinstance(val, date):
        return val
    s = str(val).strip()
    if not s or s.lower() in ("none", "null", "nan", "-"):
        return None
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(s[:10], fmt).date()
        except ValueError:
            continue
    return None

def _format_dmy_str(val) -> str:
    d = _parse_excel_date(val)
    return d.strftime("%d/%m/%Y") if d else ""

def _format_eway_cell_value(eway_bill_raw, eway_expiry_raw, for_xlsx: bool = True):
    """Shared 4-case E-Way formatter (zero UTC shift):
    1. Both eway_bill & expiry -> '{eway_bill} ({DD/MM/YYYY})'
    2. Only expiry -> Excel date cell (for_xlsx=True) or 'DD/MM/YYYY' string
    3. Only eway_bill -> '{eway_bill}'
    4. Neither / null-like -> None (or '' when not for_xlsx)
    """
    eb = str(eway_bill_raw or "").strip()
    if eb.lower() in ("none", "null", "nan", "-"):
        eb = ""
    exp_date = _parse_excel_date(eway_expiry_raw)
    exp_dmy = exp_date.strftime("%d/%m/%Y") if exp_date else ""

    if eb and exp_dmy:
        return f"{eb} ({exp_dmy})", False
    if not eb and exp_date:
        return (exp_date, True) if for_xlsx else (exp_dmy, False)
    if eb:
        return eb, False
    return (None if for_xlsx else ""), False

def _excel_num(val):
    v = safe_float(val)
    if abs(v) < 1e-9:
        return None
    return int(v) if v == int(v) else round(v, 2)

def _build_advance_cell_and_dates(trip: dict):
    raw_adv = trip.get("advance_details")
    if isinstance(raw_adv, str):
        try:
            adv_list = json.loads(raw_adv or "[]")
        except Exception:
            adv_list = []
    elif isinstance(raw_adv, list):
        adv_list = raw_adv
    else:
        adv_list = []

    valid_advs = [a for a in adv_list if isinstance(a, dict) and safe_float(a.get("amount")) > 0]
    if len(valid_advs) > 1:
        parts = []
        for a in valid_advs:
            amt = safe_float(a.get("amount"))
            parts.append(str(int(amt) if amt == int(amt) else round(amt, 2)))
        adv_val = "=" + "+".join(parts)
    elif len(valid_advs) == 1:
        amt = safe_float(valid_advs[0].get("amount"))
        adv_val = int(amt) if amt == int(amt) else round(amt, 2)
    else:
        fallback = safe_float(trip.get("adv_amt"))
        if abs(fallback) < 1e-9:
            adv_val = None
        else:
            adv_val = int(fallback) if fallback == int(fallback) else round(fallback, 2)

    dates = [_format_dmy_str(a.get("date")) for a in valid_advs]
    dates = [d for d in dates if d]
    adv_dates_str = "+".join(dates) if dates else None
    return adv_val, adv_dates_str

def _sanitize_vehicle_sheet_names(vehicle_keys: List[str]) -> dict:
    last4_counts = {}
    for clean_vn in vehicle_keys:
        l4 = _extract_last4_digits(clean_vn)
        if l4:
            last4_counts[l4] = last4_counts.get(l4, 0) + 1

    used_lower = {"summary", "all trips"}
    sheet_map = {}
    for clean_vn in vehicle_keys:
        l4 = _extract_last4_digits(clean_vn)
        candidate = clean_vn if (not l4 or last4_counts.get(l4, 0) > 1) else l4
        candidate = re.sub(r'[\\/*?:\[\]]', '', str(candidate or '')).strip() or "VEHICLE"
        candidate = candidate[:31]
        final_name = candidate
        suffix = 2
        while final_name.lower() in used_lower:
            tag = f"_{suffix}"
            final_name = f"{candidate[:31 - len(tag)]}{tag}"
            suffix += 1
        used_lower.add(final_name.lower())
        sheet_map[clean_vn] = final_name
    return sheet_map

def _populate_freight_sheet(ws, trips: List[dict], use_last4_vehicle: bool = True, include_extra_cols: bool = False) -> int:
    headers = [
        "DATE", "FROM", "TO", "VEHICLE NO", "PARTY", "OWNER NAME",
        "FREIGHT", "UNLOADING", "HOLDING", "GST", "TOTAL FREIGHT",
        "ADVANCE", "ADVANCE DATE", "TDS", "200", "BALANCE",
        "EWAY BILL & DATE"
    ]
    if include_extra_cols:
        headers.extend(["POD RECEIVED DATE", "GTA", "L R NO."])

    last_col_idx = len(headers)
    last_col_letter = get_column_letter(last_col_idx)

    header_fill = PatternFill(fill_type="solid", start_color="F4A261", end_color="F4A261")
    header_font = Font(name="Calibri", size=11, bold=True, color="000000")
    header_border = Border(
        left=Side(style="thin", color="334155"),
        right=Side(style="thin", color="334155"),
        top=Side(style="thin", color="334155"),
        bottom=Side(style="thin", color="334155"),
    )
    cell_border = Border(
        left=Side(style="thin", color="CBD5E1"),
        right=Side(style="thin", color="CBD5E1"),
        top=Side(style="thin", color="CBD5E1"),
        bottom=Side(style="thin", color="CBD5E1"),
    )
    zebra_fill = PatternFill(fill_type="solid", start_color="F8FAFC", end_color="F8FAFC")
    white_fill = PatternFill(fill_type="solid", start_color="FFFFFF", end_color="FFFFFF")
    body_font = Font(name="Calibri", size=10, color="0F172A")

    ws.row_dimensions[1].height = 28
    for c_idx, h in enumerate(headers, start=1):
        cell = ws.cell(row=1, column=c_idx, value=h)
        cell.font = header_font
        cell.fill = header_fill
        cell.border = header_border
        cell.alignment = Alignment(
            horizontal="left" if c_idx in (2, 3, 5, 13) else "center",
            vertical="center",
        )

    sorted_trips = sorted(
        trips,
        key=lambda t: (
            _parse_excel_date(t.get("trip_start_date")) or date(9999, 12, 31),
            int(t.get("trip_id") or 0),
        ),
    )

    for idx, t in enumerate(sorted_trips):
        r = idx + 2
        raw_vn = str(t.get("vehicle_number") or "").strip().upper()
        veh_display = (_extract_last4_digits(raw_vn) or raw_vn) if use_last4_vehicle else raw_vn
        adv_val, adv_dates_str = _build_advance_cell_and_dates(t)
        balance_val = 0 if t.get("amount_cleared") else f"=K{r}-SUM(L{r},N{r},O{r})"

        eway_val, eway_is_date = _format_eway_cell_value(t.get("eway_bill"), t.get("eway_bill_expiry"), for_xlsx=True)
        row_values = [
            _parse_excel_date(t.get("trip_start_date")),
            str(t.get("source_city") or "").strip().upper() or None,
            str(t.get("destination_city") or "").strip().upper() or None,
            veh_display or None,
            str(t.get("party_name") or "").strip().upper() or None,
            str(t.get("owner_name") or "").strip().upper() or None,
            _excel_num(t.get("freight_amount")),
            _excel_num(t.get("loading_charge")),
            _excel_num(t.get("holding_charge")),
            _excel_num(t.get("gst")),
            f"=SUM(G{r}:J{r})",
            adv_val,
            adv_dates_str,
            _excel_num(t.get("tds")),
            _excel_num(t.get("extra_deduction")),
            balance_val,
            eway_val,
        ]

        if include_extra_cols:
            row_values.extend([
                _parse_excel_date(t.get("pod_received_client_date")),
                str(t.get("gta_name") or "").strip().upper() or None,
                str(t.get("lr_no") or "").strip() or None,
            ])

        row_fill = zebra_fill if idx % 2 == 1 else white_fill
        for c_idx, val in enumerate(row_values, start=1):
            cell = ws.cell(row=r, column=c_idx, value=val)
            cell.font = body_font
            cell.fill = row_fill
            cell.border = cell_border
            if c_idx == 1 or c_idx == 18:
                cell.number_format = "DD/MM/YYYY"
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx == 17:
                if eway_is_date:
                    cell.number_format = "DD/MM/YYYY"
                    cell.alignment = Alignment(horizontal="center", vertical="center")
                else:
                    cell.alignment = Alignment(horizontal="left", vertical="center")
            elif c_idx in (4, 6):
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx in (7, 8, 9, 10, 12, 14, 15):
                cell.number_format = "#,##0"
                cell.alignment = Alignment(horizontal="right", vertical="center")
            elif c_idx == 11:
                cell.number_format = "#,##0.00"
                cell.alignment = Alignment(horizontal="right", vertical="center")
            elif c_idx == 16:
                cell.number_format = '#,##0.00;-#,##0.00;"-"'
                cell.alignment = Alignment(horizontal="right", vertical="center")
            else:
                cell.alignment = Alignment(horizontal="left", vertical="center")

    last_data_row = len(sorted_trips) + 1
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{last_col_letter}{max(1, last_data_row)}"

    if len(sorted_trips) >= 1:
        settled_rule = FormulaRule(
            formula=["$P2=0"],
            stopIfTrue=True,
            fill=PatternFill(fill_type="solid", start_color="BBF7D0", end_color="BBF7D0"),
            font=Font(name="Calibri", size=10, color="064E3B"),
        )
        overpaid_rule = FormulaRule(
            formula=["$P2<0"],
            stopIfTrue=True,
            fill=PatternFill(fill_type="solid", start_color="FEE2E2", end_color="FEE2E2"),
            font=Font(name="Calibri", size=10, color="7F1D1D"),
        )
        cf_range = f"A2:{last_col_letter}{last_data_row}"
        ws.conditional_formatting.add(cf_range, settled_rule)
        ws.conditional_formatting.add(cf_range, overpaid_rule)

        total_r = last_data_row + 1
        total_fill = PatternFill(fill_type="solid", start_color="E2E8F0", end_color="E2E8F0")
        total_font = Font(name="Calibri", size=11, bold=True, color="0F172A")
        total_border = Border(
            top=Side(style="thin", color="0F172A"),
            bottom=Side(style="double", color="0F172A"),
            left=Side(style="thin", color="CBD5E1"),
            right=Side(style="thin", color="CBD5E1"),
        )
        sum_formats = {
            7: "#,##0",
            8: "#,##0",
            9: "#,##0",
            10: "#,##0",
            11: "#,##0.00",
            12: "#,##0",
            14: "#,##0",
            15: "#,##0",
            16: '#,##0.00;-#,##0.00;"-"',
        }
        for c_idx in range(1, last_col_idx + 1):
            col_l = get_column_letter(c_idx)
            cell = ws.cell(row=total_r, column=c_idx)
            cell.font = total_font
            cell.fill = total_fill
            cell.border = total_border
            if c_idx == 5:
                cell.value = "TOTAL"
                cell.alignment = Alignment(horizontal="left", vertical="center")
            elif c_idx in sum_formats:
                cell.value = f"=SUM({col_l}2:{col_l}{last_data_row})"
                cell.number_format = sum_formats[c_idx]
                cell.alignment = Alignment(horizontal="right", vertical="center")
            else:
                cell.value = None

    widths = {
        "A": 13, "B": 16, "C": 16, "D": 14, "E": 42, "F": 13,
        "G": 13, "H": 12, "I": 12, "J": 12, "K": 15, "L": 14,
        "M": 24, "N": 12, "O": 12, "P": 16,
        "Q": 26, "R": 18, "S": 18, "T": 16,
    }
    for c_idx in range(1, last_col_idx + 1):
        col_l = get_column_letter(c_idx)
        ws.column_dimensions[col_l].width = widths.get(col_l, 15)

    return max(1, last_data_row)

def _populate_summary_sheet(ws, vehicle_tabs: List[tuple]):
    headers = [
        "VEHICLE NO", "TOTAL TRIPS", "TOTAL FREIGHT", "TOTAL ADVANCE",
        "TOTAL TDS", "TOTAL 200", "TOTAL BALANCE", "STATUS"
    ]
    header_fill = PatternFill(fill_type="solid", start_color="F4A261", end_color="F4A261")
    header_font = Font(name="Calibri", size=11, bold=True, color="000000")
    header_border = Border(
        left=Side(style="thin", color="334155"),
        right=Side(style="thin", color="334155"),
        top=Side(style="thin", color="334155"),
        bottom=Side(style="thin", color="334155"),
    )
    cell_border = Border(
        left=Side(style="thin", color="CBD5E1"),
        right=Side(style="thin", color="CBD5E1"),
        top=Side(style="thin", color="CBD5E1"),
        bottom=Side(style="thin", color="CBD5E1"),
    )
    body_font = Font(name="Calibri", size=10, color="0F172A")

    ws.row_dimensions[1].height = 28
    for c_idx, h in enumerate(headers, start=1):
        cell = ws.cell(row=1, column=c_idx, value=h)
        cell.font = header_font
        cell.fill = header_fill
        cell.border = header_border
        cell.alignment = Alignment(horizontal="center" if c_idx in (1, 2, 8) else "right", vertical="center")

    for idx, (display_plate, sheet_name, last_data_row) in enumerate(vehicle_tabs):
        r = idx + 2
        esc = sheet_name.replace("'", "''")
        vals = [
            display_plate,
            f"=COUNTA('{esc}'!A2:A{last_data_row})" if last_data_row >= 2 else 0,
            f"=SUM('{esc}'!K2:K{last_data_row})" if last_data_row >= 2 else 0,
            f"=SUM('{esc}'!L2:L{last_data_row})" if last_data_row >= 2 else 0,
            f"=SUM('{esc}'!N2:N{last_data_row})" if last_data_row >= 2 else 0,
            f"=SUM('{esc}'!O2:O{last_data_row})" if last_data_row >= 2 else 0,
            f"=SUM('{esc}'!P2:P{last_data_row})" if last_data_row >= 2 else 0,
            f'=IF(G{r}=0,"All Clear","Pending")',
        ]
        for c_idx, val in enumerate(vals, start=1):
            cell = ws.cell(row=r, column=c_idx, value=val)
            cell.font = body_font
            cell.border = cell_border
            if c_idx == 1:
                cell.font = Font(name="Calibri", size=10, bold=True, color="0F172A")
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx == 2:
                cell.number_format = "#,##0"
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx == 3:
                cell.number_format = "#,##0.00"
                cell.alignment = Alignment(horizontal="right", vertical="center")
            elif c_idx in (4, 5, 6):
                cell.number_format = "#,##0"
                cell.alignment = Alignment(horizontal="right", vertical="center")
            elif c_idx == 7:
                cell.number_format = '#,##0.00;-#,##0.00;"-"'
                cell.alignment = Alignment(horizontal="right", vertical="center")
            else:
                cell.alignment = Alignment(horizontal="center", vertical="center")

    last_summary_row = len(vehicle_tabs) + 1
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:H{max(1, last_summary_row)}"

    if len(vehicle_tabs) >= 1:
        settled_rule = FormulaRule(
            formula=["$G2=0"],
            stopIfTrue=True,
            fill=PatternFill(fill_type="solid", start_color="BBF7D0", end_color="BBF7D0"),
            font=Font(name="Calibri", size=10, color="064E3B"),
        )
        overpaid_rule = FormulaRule(
            formula=["$G2<0"],
            stopIfTrue=True,
            fill=PatternFill(fill_type="solid", start_color="FEE2E2", end_color="FEE2E2"),
            font=Font(name="Calibri", size=10, color="7F1D1D"),
        )
        ws.conditional_formatting.add(f"A2:H{last_summary_row}", settled_rule)
        ws.conditional_formatting.add(f"A2:H{last_summary_row}", overpaid_rule)

        total_r = last_summary_row + 1
        total_fill = PatternFill(fill_type="solid", start_color="E2E8F0", end_color="E2E8F0")
        total_font = Font(name="Calibri", size=11, bold=True, color="0F172A")
        total_border = Border(
            top=Side(style="thin", color="0F172A"),
            bottom=Side(style="double", color="0F172A"),
            left=Side(style="thin", color="CBD5E1"),
            right=Side(style="thin", color="CBD5E1"),
        )
        summary_formats = {
            2: "#,##0",
            3: "#,##0.00",
            4: "#,##0",
            5: "#,##0",
            6: "#,##0",
            7: '#,##0.00;-#,##0.00;"-"',
        }
        for c_idx in range(1, 9):
            col_l = get_column_letter(c_idx)
            cell = ws.cell(row=total_r, column=c_idx)
            cell.font = total_font
            cell.fill = total_fill
            cell.border = total_border
            if c_idx == 1:
                cell.value = "TOTAL"
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx in summary_formats:
                cell.value = f"=SUM({col_l}2:{col_l}{last_summary_row})"
                cell.number_format = summary_formats[c_idx]
                cell.alignment = Alignment(horizontal="center" if c_idx == 2 else "right", vertical="center")
            else:
                cell.value = f'=IF(G{total_r}=0,"All Clear","Pending")'
                cell.alignment = Alignment(horizontal="center", vertical="center")

    for col_l, width in {"A": 18, "B": 13, "C": 16, "D": 16, "E": 13, "F": 13, "G": 17, "H": 14}.items():
        ws.column_dimensions[col_l].width = width

def build_vehicle_ledger_workbook(
    trips: List[dict],
    vehicle_no: Optional[str] = None,
    include_extra_cols: bool = False,
    use_last4_vehicle: bool = True,
) -> openpyxl.Workbook:
    wb = openpyxl.Workbook()
    if vehicle_no:
        target_clean = clean_vehicle(vehicle_no) or str(vehicle_no).strip().upper()
        l4 = _extract_last4_digits(target_clean)
        sheet_title = re.sub(r'[\\/*?:\[\]]', '', l4 or target_clean)[:31] or "VEHICLE"
        ws = wb.active
        ws.title = sheet_title
        _populate_freight_sheet(ws, trips, use_last4_vehicle=use_last4_vehicle, include_extra_cols=include_extra_cols)
        return wb

    summary_ws = wb.active
    summary_ws.title = "SUMMARY"
    all_ws = wb.create_sheet(title="ALL TRIPS")
    _populate_freight_sheet(all_ws, trips, use_last4_vehicle=use_last4_vehicle, include_extra_cols=include_extra_cols)

    grouped = {}
    display_plates = {}
    for t in trips:
        raw_vn = str(t.get("vehicle_number") or "").strip().upper()
        clean_vn = clean_vehicle(raw_vn) or (raw_vn or "UNKNOWN")
        grouped.setdefault(clean_vn, []).append(t)
        if clean_vn not in display_plates or len(raw_vn) > len(display_plates[clean_vn]):
            display_plates[clean_vn] = raw_vn or clean_vn

    sorted_keys = sorted(grouped.keys(), key=lambda k: (_extract_last4_digits(k) or k, k))
    sheet_names = _sanitize_vehicle_sheet_names(sorted_keys)

    vehicle_tabs = []
    for clean_vn in sorted_keys:
        s_name = sheet_names[clean_vn]
        v_ws = wb.create_sheet(title=s_name)
        last_data_row = _populate_freight_sheet(
            v_ws,
            grouped[clean_vn],
            use_last4_vehicle=use_last4_vehicle,
            include_extra_cols=include_extra_cols,
        )
        vehicle_tabs.append((display_plates[clean_vn], s_name, last_data_row))

    _populate_summary_sheet(summary_ws, vehicle_tabs)
    return wb

@app.get("/export/vehicle-ledger-xlsx")
def export_vehicle_ledger_xlsx(
    request: Request,
    vehicle_no: Optional[str] = None,
    status: Optional[str] = "all",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    include_extra_cols: bool = False,
    use_last4_vehicle: bool = True,
):
    current_user = get_current_user(request)
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        query = """
            SELECT t.*, t.eway_bill, t.eway_bill_expiry, a.driver_name, a.mileage,
                   f.freight_amount, f.loading_charge, f.holding_charge, f.gst,
                   f.adv_amt, f.advance_details, f.tds, f.extra_deduction,
                   f.balance_payment, f.amount_cleared, f.pod_received_client_date,
                   f.bill_no, f.bank_account
            FROM trips t
            LEFT JOIN trip_finances f ON t.trip_id = f.trip_id
            LEFT JOIN assets a ON t.vehicle_number = a.vehicle_number
            WHERE 1=1
        """
        params = []
        status_norm = (status or "all").strip().lower()
        if status_norm == "active":
            query += " AND t.actual_delivery_date IS NULL"
        elif status_norm == "completed":
            query += " AND t.actual_delivery_date IS NOT NULL"

        if start_date:
            try:
                s_date = date.fromisoformat(str(start_date).strip()[:10])
                query += " AND t.trip_start_date >= %s"
                params.append(s_date)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid start_date format. Expected YYYY-MM-DD.")

        if end_date:
            try:
                e_date = date.fromisoformat(str(end_date).strip()[:10])
                query += " AND t.trip_start_date <= %s"
                params.append(e_date)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid end_date format. Expected YYYY-MM-DD.")

        query += " ORDER BY t.trip_start_date ASC NULLS LAST, t.trip_id ASC;"
        cursor.execute(query, tuple(params))
        cols = [d[0] for d in cursor.description]
        trips = [dict(zip(cols, row)) for row in cursor.fetchall()]

        if vehicle_no and str(vehicle_no).strip():
            v_query = clean_vehicle(vehicle_no)
            if v_query and re.search(r"[A-Z]", v_query):
                exact_matches = [t for t in trips if clean_vehicle(t.get("vehicle_number")) == v_query]
                trips = exact_matches if exact_matches else [t for t in trips if is_vehicle_match(vehicle_no, t.get("vehicle_number"))]
            else:
                trips = [t for t in trips if is_vehicle_match(vehicle_no, t.get("vehicle_number"))]

        wb = build_vehicle_ledger_workbook(
            trips=trips,
            vehicle_no=vehicle_no.strip() if (vehicle_no and str(vehicle_no).strip()) else None,
            include_extra_cols=include_extra_cols,
            use_last4_vehicle=use_last4_vehicle,
        )

        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)

        veh_tag = clean_vehicle(vehicle_no) if (vehicle_no and str(vehicle_no).strip()) else "ALL_VEHICLES"
        date_tag = f"{start_date or 'ALL'}_to_{end_date or 'ALL'}" if (start_date or end_date) else date.today().isoformat()
        filename = f"Vehicle_Freight_Ledger_{veh_tag}_{date_tag}.xlsx"

        try:
            cursor.execute(
                "INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)",
                ("Vehicle Excel Export", f"Exported {len(trips)} trips ({veh_tag}) to {filename}", current_user),
            )
            conn.commit()
        except Exception:
            conn.rollback()

        return StreamingResponse(
            buf,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Cache-Control": "no-store",
            },
        )
    finally:
        cursor.close()
        conn.close()


# --- SPLIT BLUE FINANCE LEDGER (.XLSX) BUILDER & EXPORT ---
def _resolve_blue_fastag_tag(trip: dict) -> Optional[str]:
    raw_explicit = str(trip.get("fastag_tag") or "").strip().upper()
    if raw_explicit:
        return raw_explicit
    raw_ft = trip.get("fastag_details")
    if isinstance(raw_ft, str):
        try:
            ft_list = json.loads(raw_ft or "[]")
        except Exception:
            ft_list = []
    elif isinstance(raw_ft, list):
        ft_list = raw_ft
    else:
        ft_list = []
    source_files = [str(item.get("source_file") or "").strip().lower() for item in ft_list if isinstance(item, dict)]
    has_id = any("consolidatedstatement" in sf for sf in source_files)
    has_a = any("financial_toll_summary" in sf for sf in source_files)
    if has_id and not has_a:
        return "ID"
    if has_a and not has_id:
        return "A"
    return None


def _normalize_taabi_km(raw_dist) -> float:
    d = safe_float(raw_dist)
    if d <= 0:
        return 0.0
    if d > 10000:
        d = d / 1000.0
    return d


def _is_readable_loc_py(loc) -> bool:
    s = str(loc or "").strip()
    return bool(s and s not in ("-", "Location Unavailable") and not s.startswith("Lat:"))


def _excel_num_keep_zero(val):
    v = safe_float(val)
    return int(v) if v == int(v) else round(v, 2)


def build_blue_finance_workbook(
    trips: List[dict],
    report_date: date,
    hsd_rate: float = 99.0,
    bulk_gps: Optional[dict] = None,
    bulk_fuel: Optional[dict] = None,
    ysd_map: Optional[dict] = None,
    adv_balance: float = 0.0,
    hsd_balance: float = 0.0,
    a_balance: float = 0.0,
    id_balance: float = 0.0,
    status: str = "active",
    vehicle_no: Optional[str] = None,
) -> openpyxl.Workbook:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = f"Blue_Finance_{report_date.strftime('%d-%m-%Y')}"[:31]

    bulk_gps = bulk_gps or {}
    bulk_fuel = bulk_fuel or {}
    ysd_map = ysd_map or {}
    rep_iso = report_date.isoformat()
    rep_dmy = report_date.strftime("%d/%m/%Y")
    status_norm = (status or "active").strip().lower()
    if status_norm not in ("active", "completed", "all"):
        status_norm = "active"
    hsd_rate_val = safe_float(hsd_rate) or 99.0
    hsd_rate_lit = int(hsd_rate_val) if hsd_rate_val == int(hsd_rate_val) else round(hsd_rate_val, 2)

    # Top vs Bottom section split respecting Trip Status filter
    running_trips = []
    loading_trips = []
    for raw_t in trips:
        t = enrich_trip_driver_advance(dict(raw_t))
        start_d = _parse_excel_date(t.get("trip_start_date"))
        start_iso = start_d.isoformat() if start_d else ""
        t_status = str(t.get("tracking_status") or "").strip().upper()
        is_active_trip = not bool(t.get("actual_delivery_date"))

        if status_norm == "completed":
            running_trips.append(t)
        elif status_norm == "all":
            if is_active_trip and ((start_iso and start_iso >= rep_iso) or ("LOADING" in t_status)):
                loading_trips.append(t)
            else:
                running_trips.append(t)
        else:
            if (start_iso and start_iso >= rep_iso) or ("LOADING" in t_status):
                loading_trips.append(t)
            else:
                running_trips.append(t)

    running_trips.sort(
        key=lambda t: (
            _extract_last4_digits(t.get("vehicle_number")) or str(t.get("vehicle_number") or "").upper(),
            _parse_excel_date(t.get("trip_start_date")) or date(9999, 12, 31),
            int(t.get("trip_id") or 0),
        )
    )
    loading_trips.sort(
        key=lambda t: (
            _parse_excel_date(t.get("trip_start_date")) or date(9999, 12, 31),
            _extract_last4_digits(t.get("vehicle_number")) or str(t.get("vehicle_number") or "").upper(),
            int(t.get("trip_id") or 0),
        )
    )

    # Shared styles
    title_font = Font(name="Calibri", size=14, bold=True, color="0F172A")
    title_fill = PatternFill(fill_type="solid", start_color="DBEAFE", end_color="DBEAFE")
    section_font = Font(name="Calibri", size=10, bold=True, color="1E293B")
    section_fill = PatternFill(fill_type="solid", start_color="E2E8F0", end_color="E2E8F0")
    header_fill = PatternFill(fill_type="solid", start_color="334155", end_color="334155")
    header_font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
    header_border = Border(
        left=Side(style="thin", color="1E293B"),
        right=Side(style="thin", color="1E293B"),
        top=Side(style="thin", color="1E293B"),
        bottom=Side(style="thin", color="1E293B"),
    )
    cell_border = Border(
        left=Side(style="thin", color="CBD5E1"),
        right=Side(style="thin", color="CBD5E1"),
        top=Side(style="thin", color="CBD5E1"),
        bottom=Side(style="thin", color="CBD5E1"),
    )
    footer_border = Border(
        left=Side(style="thin", color="475569"),
        right=Side(style="thin", color="475569"),
        top=Side(style="thin", color="0F172A"),
        bottom=Side(style="double", color="0F172A"),
    )
    zebra_fill = PatternFill(fill_type="solid", start_color="F8FAFC", end_color="F8FAFC")
    white_fill = PatternFill(fill_type="solid", start_color="FFFFFF", end_color="FFFFFF")
    yellow_fill = PatternFill(fill_type="solid", start_color="FEF9C3", end_color="FEF9C3")
    footer_fill = PatternFill(fill_type="solid", start_color="E2E8F0", end_color="E2E8F0")
    body_font = Font(name="Calibri", size=10, color="0F172A")
    bold_font = Font(name="Calibri", size=10, bold=True, color="0F172A")

    top_banner_label = (
        "COMPLETED TRIPS"
        if status_norm == "completed"
        else ("RUNNING / IN-TRANSIT & COMPLETED" if status_norm == "all" else "RUNNING / IN-TRANSIT")
    )
    top_empty_label = (
        "(No Completed Trips)"
        if status_norm == "completed"
        else ("(No Running / Completed Trips)" if status_norm == "all" else "(No Running Trips)")
    )
    top_total_label = (
        "COMPLETED TOTAL"
        if status_norm == "completed"
        else ("RUNNING / COMPLETED TOTAL" if status_norm == "all" else "RUNNING TOTAL")
    )
    clean_veh_title = clean_vehicle(vehicle_no) if (vehicle_no and str(vehicle_no).strip().lower() not in ("", "all")) else ""
    title_suffix = f" ({status_norm.upper()}" + (f" • {clean_veh_title})" if clean_veh_title else ")") if (status_norm != "active" or clean_veh_title) else ""

    # Row 1: Title with DD/MM/YYYY report date
    ws.merge_cells("A1:S1")
    ws.row_dimensions[1].height = 28
    title_cell = ws.cell(row=1, column=1, value=f"BLUE FINANCE REPORT — {rep_dmy}{title_suffix}")
    title_cell.font = title_font
    title_cell.fill = title_fill
    title_cell.alignment = Alignment(horizontal="center", vertical="center")
    for c_i in range(1, 20):
        ws.cell(row=1, column=c_i).border = header_border
        ws.cell(row=1, column=c_i).fill = title_fill

    # ---------------- SECTION 1: TOP TABLE (RUNNING / IN-TRANSIT OR COMPLETED) ----------------
    ws.merge_cells("A2:S2")
    ws.row_dimensions[2].height = 20
    s1_cell = ws.cell(row=2, column=1, value=top_banner_label)
    s1_cell.font = section_font
    s1_cell.fill = section_fill
    s1_cell.alignment = Alignment(horizontal="left", vertical="center")
    for c_i in range(1, 20):
        ws.cell(row=2, column=c_i).fill = section_fill
        ws.cell(row=2, column=c_i).border = cell_border

    top_headers = [
        "VEH NO", "TAG", "DATE", "PARTY", "FROM", "TO", "M LOCATION",
        "KMS COVERED", "KMS PENDING", "HSD IN TANK", "HSD", "ROUND OFF HSD",
        "ADV", "FASTAG", "FASTAG ROUND OFF", "PAID HSD", "PAID ADV",
        "NILL / EXCESS / DUE", "EWAY BILL & DATE"
    ]
    top_header_row = 3
    ws.row_dimensions[top_header_row].height = 28
    for c_idx, h in enumerate(top_headers, start=1):
        c = ws.cell(row=top_header_row, column=c_idx, value=h)
        c.font = header_font
        c.fill = header_fill
        c.border = header_border
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

    top_start = 4
    has_top_rows = len(running_trips) > 0
    top_iterable = running_trips if has_top_rows else [None]
    top_editable_cols = {8, 9, 10, 12, 13, 16, 17, 18}

    for idx, t in enumerate(top_iterable):
        r = top_start + idx
        if t is None:
            row_vals = [top_empty_label] + [None] * 18
            eway_is_date = False
        else:
            raw_vn = str(t.get("vehicle_number") or "").strip().upper()
            veh_last4 = _extract_last4_digits(raw_vn) or raw_vn
            tag_val = _resolve_blue_fastag_tag(t)
            is_active_row = not bool(t.get("actual_delivery_date"))
            gps_info = (_find_in_bulk_map(bulk_gps, raw_vn) or {}) if is_active_row else {}
            fuel_info = (_find_in_bulk_map(bulk_fuel, raw_vn) or {}) if is_active_row else {}

            if is_active_row:
                m_loc = (
                    gps_info.get("location") if _is_readable_loc_py(gps_info.get("location"))
                    else (t.get("tracking_location") if _is_readable_loc_py(t.get("tracking_location")) else t.get("source_city"))
                )
            else:
                m_loc = (
                    t.get("tracking_location") if _is_readable_loc_py(t.get("tracking_location"))
                    else (t.get("destination_city") or t.get("source_city"))
                )
            m_loc = str(m_loc or "").strip().upper() or None

            total_km = safe_float(t.get("total_km"))
            kms_cov = _normalize_taabi_km(fuel_info.get("distance")) if is_active_row else 0.0
            if kms_cov <= 0 and is_active_row:
                kms_cov = _normalize_taabi_km(fuel_info.get("yesterday_distance"))
            if kms_cov <= 0 and is_active_row:
                kms_cov = _normalize_taabi_km(ysd_map.get(raw_vn))
            if kms_cov <= 0:
                kms_cov = _normalize_taabi_km(t.get("yesterday_km"))
            if kms_cov < 0:
                kms_cov = 0.0

            kms_cov_val = round(kms_cov, 1) if kms_cov > 0 else None
            kms_pend_val = round(max(0.0, total_km - max(0.0, kms_cov)), 1) if total_km > 0 else None

            raw_tank = gps_info.get("fuel") if is_active_row else None
            try:
                parsed_tank = float(raw_tank) if raw_tank not in (None, "", "N/A") else None
            except (ValueError, TypeError):
                parsed_tank = None
            tank_val = round(parsed_tank, 2) if (parsed_tank is not None and parsed_tank >= 0) else None

            mile = safe_float(t.get("mileage"))
            mile_val = round(mile, 2) if mile > 0 else 5.5
            mile_str = int(mile_val) if mile_val == int(mile_val) else mile_val

            adv_pending = max(0.0, safe_float(t.get("driver_adv_pending")))
            adv_val = _excel_num_keep_zero(adv_pending)
            eway_val, eway_is_date = _format_eway_cell_value(t.get("eway_bill"), t.get("eway_bill_expiry"), for_xlsx=True)
            ft_est = safe_float(t.get("fastag_estimate"))
            top_fastag_val = _excel_num_keep_zero(ft_est) if (total_km <= 0 and ft_est > 0) else f'=IF(I{r}="","",I{r}*5.75)'

            row_vals = [
                veh_last4 or None,
                tag_val,
                _parse_excel_date(t.get("trip_start_date")),
                str(t.get("party_name") or "").strip().upper() or None,
                str(t.get("source_city") or "").strip().upper() or None,
                str(t.get("destination_city") or "").strip().upper() or None,
                m_loc,
                kms_cov_val,
                kms_pend_val,
                tank_val,
                f'=IF(I{r}="","",(I{r}/{mile_str})-J{r}+50)',
                None,
                adv_val,
                top_fastag_val,
                f'=IF(N{r}="","",ROUND(N{r}/100,0)*100)',
                None,
                None,
                None,
                eway_val,
            ]

        base_fill = zebra_fill if idx % 2 == 1 else white_fill
        for c_idx, val in enumerate(row_vals, start=1):
            c = ws.cell(row=r, column=c_idx, value=val)
            c.font = bold_font if c_idx == 1 else body_font
            c.fill = yellow_fill if (t is not None and c_idx in top_editable_cols) else base_fill
            c.border = cell_border
            if c_idx in (1, 2):
                c.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx == 3 or (c_idx == 19 and eway_is_date):
                c.number_format = "DD/MM/YYYY"
                c.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx in (8, 9, 10, 12, 13, 15, 16, 17):
                c.number_format = "#,##0.##" if c_idx in (8, 9, 10) else "#,##0"
                c.alignment = Alignment(horizontal="right", vertical="center")
            elif c_idx in (11, 14):
                c.number_format = "#,##0.00"
                c.alignment = Alignment(horizontal="right", vertical="center")
            else:
                c.alignment = Alignment(horizontal="left", vertical="center")

    top_end = top_start + len(top_iterable) - 1
    top_tot1 = top_end + 1
    top_tot2 = top_end + 2
    top_tot3 = top_end + 3
    top_tot4 = top_end + 4

    for f_row in (top_tot1, top_tot2, top_tot3, top_tot4):
        for c_idx in range(1, 20):
            fc = ws.cell(row=f_row, column=c_idx)
            fc.font = bold_font
            fc.fill = footer_fill
            fc.border = footer_border

    ws.cell(row=top_tot1, column=4, value=top_total_label).alignment = Alignment(horizontal="left", vertical="center")
    c_l_top = ws.cell(row=top_tot1, column=12, value=f"=SUM(L{top_start}:L{top_end})" if has_top_rows else 0)
    c_l_top.number_format = '#,##0" LITRES"'
    c_l_top.alignment = Alignment(horizontal="right", vertical="center")
    c_m_top = ws.cell(row=top_tot1, column=13, value=f"=SUM(M{top_start}:M{top_end})" if has_top_rows else 0)
    c_m_top.number_format = "#,##0"
    c_m_top.alignment = Alignment(horizontal="right", vertical="center")
    ws.cell(row=top_tot1, column=14, value="ID").alignment = Alignment(horizontal="center", vertical="center")
    c_o_top1 = ws.cell(row=top_tot1, column=15, value=f'=SUMIF(B{top_start}:B{top_end},"ID",O{top_start}:O{top_end})' if has_top_rows else 0)
    c_o_top1.number_format = "#,##0"
    c_o_top1.alignment = Alignment(horizontal="right", vertical="center")

    ws.cell(row=top_tot2, column=14, value="A").alignment = Alignment(horizontal="center", vertical="center")
    c_o_top2 = ws.cell(row=top_tot2, column=15, value=f'=SUMIF(B{top_start}:B{top_end},"A",O{top_start}:O{top_end})' if has_top_rows else 0)
    c_o_top2.number_format = "#,##0"
    c_o_top2.alignment = Alignment(horizontal="right", vertical="center")

    ws.cell(row=top_tot3, column=14, value="UNTAGGED").alignment = Alignment(horizontal="center", vertical="center")
    c_o_top3 = ws.cell(row=top_tot3, column=15, value=f'=SUMIF(B{top_start}:B{top_end},"",O{top_start}:O{top_end})' if has_top_rows else 0)
    c_o_top3.number_format = "#,##0"
    c_o_top3.alignment = Alignment(horizontal="right", vertical="center")

    ws.cell(row=top_tot4, column=14, value="TOTAL FT").alignment = Alignment(horizontal="center", vertical="center")
    c_o_top4 = ws.cell(row=top_tot4, column=15, value=f"=SUM(O{top_start}:O{top_end})" if has_top_rows else 0)
    c_o_top4.number_format = "#,##0"
    c_o_top4.alignment = Alignment(horizontal="right", vertical="center")

    # 1 blank spacer row at top_tot4 + 1
    # ---------------- SECTION 2: BOTTOM TABLE (LOADING) ----------------
    bot_banner_row = top_tot4 + 2
    ws.merge_cells(f"A{bot_banner_row}:S{bot_banner_row}")
    ws.row_dimensions[bot_banner_row].height = 20
    s2_cell = ws.cell(row=bot_banner_row, column=1, value="LOADING")
    s2_cell.font = section_font
    s2_cell.fill = section_fill
    s2_cell.alignment = Alignment(horizontal="left", vertical="center")
    for c_i in range(1, 20):
        ws.cell(row=bot_banner_row, column=c_i).fill = section_fill
        ws.cell(row=bot_banner_row, column=c_i).border = cell_border

    bot_headers = [
        "V. NO.", "TAG", "DATE", "PARTY", "FROM", "TO", "KMS",
        "HSD IN TANK", "HSD", "ROUND OFF HSD", "ADV", "ADV ROUND OFF",
        "ADV PENDING", "FASTAG", "FASTAG ROUND OFF", "PAID HSD", "PAID ADV",
        "NILL / EXCESS / DUE", "EWAY BILL & DATE"
    ]
    bot_header_row = bot_banner_row + 1
    ws.row_dimensions[bot_header_row].height = 28
    for c_idx, h in enumerate(bot_headers, start=1):
        c = ws.cell(row=bot_header_row, column=c_idx, value=h)
        c.font = header_font
        c.fill = header_fill
        c.border = header_border
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

    bot_start = bot_header_row + 1
    has_bot_rows = len(loading_trips) > 0
    bot_iterable = loading_trips if has_bot_rows else [None]
    bot_editable_cols = {7, 8, 10, 16, 17, 18}

    for idx, t in enumerate(bot_iterable):
        r = bot_start + idx
        if t is None:
            row_vals = ["(No Loading Trips)"] + [None] * 18
            eway_is_date = False
        else:
            raw_vn = str(t.get("vehicle_number") or "").strip().upper()
            veh_last4 = _extract_last4_digits(raw_vn) or raw_vn
            tag_val = _resolve_blue_fastag_tag(t)
            is_active_row = not bool(t.get("actual_delivery_date"))
            gps_info = (_find_in_bulk_map(bulk_gps, raw_vn) or {}) if is_active_row else {}

            total_km = safe_float(t.get("total_km"))
            kms_val = (int(total_km) if total_km == int(total_km) else round(total_km, 1)) if total_km > 0 else None

            raw_tank = gps_info.get("fuel") if is_active_row else None
            try:
                parsed_tank = float(raw_tank) if raw_tank not in (None, "", "N/A") else None
            except (ValueError, TypeError):
                parsed_tank = None
            tank_val = round(parsed_tank, 2) if (parsed_tank is not None and parsed_tank >= 0) else None

            mile = safe_float(t.get("mileage"))
            mile_val = round(mile, 2) if mile > 0 else 5.5
            mile_str = int(mile_val) if mile_val == int(mile_val) else mile_val

            paid_adv = safe_float(t.get("driver_adv_paid"))
            paid_adv_val = _excel_num_keep_zero(paid_adv)
            eway_val, eway_is_date = _format_eway_cell_value(t.get("eway_bill"), t.get("eway_bill_expiry"), for_xlsx=True)
            ft_est = safe_float(t.get("fastag_estimate"))
            bot_fastag_val = _excel_num_keep_zero(ft_est) if (total_km <= 0 and ft_est > 0) else f'=IF(G{r}="","",G{r}*5.75)'

            row_vals = [
                veh_last4 or None,
                tag_val,
                _parse_excel_date(t.get("trip_start_date")),
                str(t.get("party_name") or "").strip().upper() or None,
                str(t.get("source_city") or "").strip().upper() or None,
                str(t.get("destination_city") or "").strip().upper() or None,
                kms_val,
                tank_val,
                f'=IF(G{r}="","",(G{r}/{mile_str})-H{r}+50)',
                None,
                f'=IF(G{r}="","",G{r}*3.5)',
                f'=IF(K{r}="","",ROUND(K{r}/500,0)*500)',
                f'=IF(G{r}="","",L{r}-Q{r})',
                bot_fastag_val,
                f'=IF(N{r}="","",ROUND(N{r}/100,0)*100)',
                None,
                paid_adv_val,
                None,
                eway_val,
            ]

        base_fill = zebra_fill if idx % 2 == 1 else white_fill
        for c_idx, val in enumerate(row_vals, start=1):
            c = ws.cell(row=r, column=c_idx, value=val)
            c.font = bold_font if c_idx == 1 else body_font
            c.fill = yellow_fill if (t is not None and c_idx in bot_editable_cols) else base_fill
            c.border = cell_border
            if c_idx in (1, 2):
                c.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx == 3 or (c_idx == 19 and eway_is_date):
                c.number_format = "DD/MM/YYYY"
                c.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx in (7, 8, 10, 11, 12, 13, 15, 16, 17):
                c.number_format = "#,##0.##" if c_idx in (7, 8) else "#,##0"
                c.alignment = Alignment(horizontal="right", vertical="center")
            elif c_idx in (9, 14):
                c.number_format = "#,##0.00"
                c.alignment = Alignment(horizontal="right", vertical="center")
            else:
                c.alignment = Alignment(horizontal="left", vertical="center")

    bot_end = bot_start + len(bot_iterable) - 1
    bot_tot1 = bot_end + 1
    bot_tot2 = bot_end + 2
    bot_tot3 = bot_end + 3
    bot_tot4 = bot_end + 4

    for f_row in (bot_tot1, bot_tot2, bot_tot3, bot_tot4):
        for c_idx in range(1, 20):
            fc = ws.cell(row=f_row, column=c_idx)
            fc.font = bold_font
            fc.fill = footer_fill
            fc.border = footer_border

    ws.cell(row=bot_tot1, column=4, value="LOADING TOTAL").alignment = Alignment(horizontal="left", vertical="center")
    c_j_bot = ws.cell(row=bot_tot1, column=10, value=f"=SUM(J{bot_start}:J{bot_end})" if has_bot_rows else 0)
    c_j_bot.number_format = '#,##0" LITRES"'
    c_j_bot.alignment = Alignment(horizontal="right", vertical="center")
    c_m_bot = ws.cell(row=bot_tot1, column=13, value=f"=SUM(M{bot_start}:M{bot_end})" if has_bot_rows else 0)
    c_m_bot.number_format = "#,##0"
    c_m_bot.alignment = Alignment(horizontal="right", vertical="center")
    ws.cell(row=bot_tot1, column=14, value="ID").alignment = Alignment(horizontal="center", vertical="center")
    c_o_bot1 = ws.cell(row=bot_tot1, column=15, value=f'=SUMIF(B{bot_start}:B{bot_end},"ID",O{bot_start}:O{bot_end})' if has_bot_rows else 0)
    c_o_bot1.number_format = "#,##0"
    c_o_bot1.alignment = Alignment(horizontal="right", vertical="center")

    ws.cell(row=bot_tot2, column=14, value="A").alignment = Alignment(horizontal="center", vertical="center")
    c_o_bot2 = ws.cell(row=bot_tot2, column=15, value=f'=SUMIF(B{bot_start}:B{bot_end},"A",O{bot_start}:O{bot_end})' if has_bot_rows else 0)
    c_o_bot2.number_format = "#,##0"
    c_o_bot2.alignment = Alignment(horizontal="right", vertical="center")

    ws.cell(row=bot_tot3, column=14, value="UNTAGGED").alignment = Alignment(horizontal="center", vertical="center")
    c_o_bot3 = ws.cell(row=bot_tot3, column=15, value=f'=SUMIF(B{bot_start}:B{bot_end},"",O{bot_start}:O{bot_end})' if has_bot_rows else 0)
    c_o_bot3.number_format = "#,##0"
    c_o_bot3.alignment = Alignment(horizontal="right", vertical="center")

    ws.cell(row=bot_tot4, column=14, value="TOTAL FT").alignment = Alignment(horizontal="center", vertical="center")
    c_o_bot4 = ws.cell(row=bot_tot4, column=15, value=f"=SUM(O{bot_start}:O{bot_end})" if has_bot_rows else 0)
    c_o_bot4.number_format = "#,##0"
    c_o_bot4.alignment = Alignment(horizontal="right", vertical="center")

    # ---------------- SECTION 3: GRAND SUMMARY BOX (COLS D-G) ----------------
    sum_head = bot_tot4 + 2
    ws.row_dimensions[sum_head].height = 24
    for offset, title_txt in enumerate(("SUMMARY", "REQUIRED", "BALANCE", "PENDING")):
        sc = ws.cell(row=sum_head, column=4 + offset, value=title_txt)
        sc.font = header_font
        sc.fill = header_fill
        sc.border = header_border
        sc.alignment = Alignment(horizontal="left" if offset == 0 else "right", vertical="center")

    summary_rows = [
        ("TOTAL ADV=", f"=M{top_tot1}+M{bot_tot1}", _excel_num_keep_zero(adv_balance)),
        ("TOTAL HSD=", f"=(L{top_tot1}+J{bot_tot1})*{hsd_rate_lit}", _excel_num_keep_zero(hsd_balance)),
        ("A=", f"=O{top_tot2}+O{bot_tot2}", _excel_num_keep_zero(a_balance)),
        ("ID=", f"=O{top_tot1}+O{bot_tot1}", _excel_num_keep_zero(id_balance)),
        ("UNTAGGED=", f"=O{top_tot3}+O{bot_tot3}", 0),
        ("ALL FASTAG=", f"=O{top_tot4}+O{bot_tot4}", 0),
    ]
    for s_idx, (lbl, req_formula, bal_val) in enumerate(summary_rows):
        sr = sum_head + 1 + s_idx
        c_lbl = ws.cell(row=sr, column=4, value=lbl)
        c_lbl.font = bold_font
        c_lbl.fill = footer_fill
        c_lbl.border = cell_border
        c_lbl.alignment = Alignment(horizontal="left", vertical="center")

        c_req = ws.cell(row=sr, column=5, value=req_formula)
        c_req.font = bold_font
        c_req.fill = white_fill
        c_req.border = cell_border
        c_req.number_format = "#,##0"
        c_req.alignment = Alignment(horizontal="right", vertical="center")

        c_bal = ws.cell(row=sr, column=6, value=bal_val)
        c_bal.font = body_font
        c_bal.fill = yellow_fill
        c_bal.border = cell_border
        c_bal.number_format = "#,##0"
        c_bal.alignment = Alignment(horizontal="right", vertical="center")

        c_pen = ws.cell(row=sr, column=7, value=f"=E{sr}-F{sr}")
        c_pen.font = bold_font
        c_pen.fill = white_fill
        c_pen.border = cell_border
        c_pen.number_format = "#,##0"
        c_pen.alignment = Alignment(horizontal="right", vertical="center")

    col_widths = {
        "A": 10, "B": 7, "C": 12, "D": 28, "E": 15, "F": 15, "G": 24,
        "H": 13, "I": 13, "J": 13, "K": 12, "L": 15, "M": 13,
        "N": 12, "O": 16, "P": 12, "Q": 12, "R": 18, "S": 24,
    }
    for col_l, w in col_widths.items():
        ws.column_dimensions[col_l].width = w

    ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0

    wb.calculation.calcMode = 'auto'
    wb.calculation.fullCalcOnLoad = True
    return wb


@app.get("/export/blue-finance-xlsx")
def export_blue_finance_xlsx(
    request: Request,
    report_date: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    hsd_rate: float = 99.0,
    include_taabi: bool = True,
    status: str = "active",
    vehicle_no: Optional[str] = None,
    adv_balance: float = 0.0,
    hsd_balance: float = 0.0,
    a_balance: float = 0.0,
    id_balance: float = 0.0,
):
    current_user = get_current_user(request)
    ist = timezone(timedelta(hours=5, minutes=30))

    s_date_obj = None
    if start_date and str(start_date).strip():
        try:
            s_date_obj = date.fromisoformat(str(start_date).strip()[:10])
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid start_date format. Expected YYYY-MM-DD.")

    e_date_obj = None
    if end_date and str(end_date).strip():
        try:
            e_date_obj = date.fromisoformat(str(end_date).strip()[:10])
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid end_date format. Expected YYYY-MM-DD.")

    if report_date and str(report_date).strip():
        try:
            rep_date = date.fromisoformat(str(report_date).strip()[:10])
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid report_date format. Expected YYYY-MM-DD.")
    elif e_date_obj is not None:
        rep_date = e_date_obj
    else:
        rep_date = datetime.now(ist).date()

    status_norm = (status or "active").strip().lower()
    if status_norm not in ("active", "completed", "all"):
        status_norm = "active"

    veh_filter_raw = str(vehicle_no or "").strip()
    has_vehicle_filter = bool(veh_filter_raw and veh_filter_raw.lower() != "all")

    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        query = """
            SELECT DISTINCT ON (t.trip_id)
                   t.*, t.eway_bill, t.eway_bill_expiry,
                   a.driver_name, a.mileage, a.fastag_tag,
                   f.freight_amount, f.total_km, f.fastag_estimate,
                   f.driver_advance, f.driver_remaining, f.driver_total,
                   f.driver_paid, f.driver_hisaab_entries, f.fastag_details
            FROM trips t
            LEFT JOIN trip_finances f ON t.trip_id = f.trip_id
            LEFT JOIN assets a ON t.vehicle_number = a.vehicle_number
            WHERE 1=1
        """
        params = []
        if status_norm == "active":
            query += " AND t.actual_delivery_date IS NULL"
        elif status_norm == "completed":
            query += " AND t.actual_delivery_date IS NOT NULL"

        if s_date_obj is not None:
            query += " AND t.trip_start_date >= %s"
            params.append(s_date_obj)
        if e_date_obj is not None:
            query += " AND t.trip_start_date <= %s"
            params.append(e_date_obj)
        query += " ORDER BY t.trip_id ASC;"

        cursor.execute(query, tuple(params))
        cols = [d[0] for d in cursor.description]
        trips = [dict(zip(cols, row)) for row in cursor.fetchall()]

        if has_vehicle_filter:
            trips = [t for t in trips if is_vehicle_match(veh_filter_raw, t.get("vehicle_number"))]

        has_any_active = any(not bool(t.get("actual_delivery_date")) for t in trips)
        bulk_gps = {}
        bulk_fuel = {}
        ysd_map = {}
        if include_taabi and status_norm != "completed" and has_any_active:
            try:
                bulk_gps = get_bulk_taabi() or {}
            except Exception as e:
                print(f"Blue Finance Taabi GPS fallback: {e}")
                bulk_gps = {}
            today_ist_str = datetime.now(ist).strftime("%Y-%m-%d")
            with _ysd_cache_lock:
                if _ysd_cache.get("date") == today_ist_str:
                    ysd_map = dict(_ysd_cache.get("data") or {})
            if not ysd_map:
                try:
                    bulk_fuel = get_bulk_fuel_active() or {}
                except Exception as e:
                    print(f"Blue Finance Taabi Fuel fallback: {e}")
                    bulk_fuel = {}

        wb = build_blue_finance_workbook(
            trips=trips,
            report_date=rep_date,
            hsd_rate=hsd_rate,
            bulk_gps=bulk_gps,
            bulk_fuel=bulk_fuel,
            ysd_map=ysd_map,
            adv_balance=adv_balance,
            hsd_balance=hsd_balance,
            a_balance=a_balance,
            id_balance=id_balance,
            status=status_norm,
            vehicle_no=veh_filter_raw if has_vehicle_filter else None,
        )

        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)

        status_label = status_norm.upper()
        if s_date_obj or e_date_obj:
            date_tag = f"{s_date_obj.isoformat() if s_date_obj else 'ALL'}_to_{e_date_obj.isoformat() if e_date_obj else rep_date.isoformat()}"
        else:
            date_tag = rep_date.strftime("%d-%m-%Y")
        veh_segment = f"_{clean_vehicle(veh_filter_raw) or veh_filter_raw.upper()}" if has_vehicle_filter else ""
        filename = f"Blue_Finance_{status_label}{veh_segment}_{date_tag}.xlsx"
        try:
            cursor.execute(
                "INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)",
                ("Blue Finance Excel Export", f"Exported {len(trips)} trips (status={status_norm}, range={s_date_obj or 'ALL'}..{e_date_obj or rep_date}) to {filename}", current_user),
            )
            conn.commit()
        except Exception:
            conn.rollback()

        return StreamingResponse(
            buf,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Cache-Control": "no-store",
            },
        )
    finally:
        cursor.close()
        conn.close()

def _norm_reconcile_fp(val):
    return str(val or "").lstrip("'").strip().upper()


def _norm_reconcile_place(val):
    return re.sub(r"[^a-z0-9]+", "", str(val or "").lower())


def _chronological_sort_key(entry):
    d = str(entry.get("date") or "")[:10]
    t_raw = str(entry.get("txn_time") or "").strip()
    m = re.match(r"^(\d{2})-(\d{2})-(\d{4})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?$", t_raw)
    if m:
        dd, mm, yyyy, hhmm = m.groups()
        return f"{yyyy}-{mm}-{dd} {hhmm or '00:00'}"
    m2 = re.match(r"^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?$", t_raw)
    if m2:
        yyyy, mm, dd, hhmm = m2.groups()
        return f"{yyyy}-{mm}-{dd} {hhmm or '00:00'}"
    return f"{d} 00:00" if d else "0000-00-00 00:00"


def _find_target_trip_for_record(trips_for_v, rec_date):
    if not trips_for_v:
        return None
    for idx, t_data in enumerate(trips_for_v):
        curr_start = t_data["start"]
        buffered_start = (
            (datetime.strptime(curr_start, "%Y-%m-%d") - timedelta(days=1)).strftime("%Y-%m-%d")
            if idx == 0
            else curr_start
        )
        t_deliv = t_data.get("deliv")
        next_start = trips_for_v[idx + 1]["start"] if idx + 1 < len(trips_for_v) else None

        if t_deliv:
            if buffered_start <= rec_date <= t_deliv:
                return t_data
        elif next_start:
            if buffered_start <= rec_date < next_start:
                return t_data
        else:
            if buffered_start <= rec_date:
                return t_data

    future_trips = [t for t in trips_for_v if t["start"] >= rec_date]
    if future_trips:
        return min(future_trips, key=lambda t: (t["start"], t["trip_id"]))

    past_trips = [t for t in trips_for_v if t["start"] <= rec_date]
    if past_trips:
        return max(past_trips, key=lambda t: (t["start"], t["trip_id"]))

    return trips_for_v[-1]


def _pop_global_duplicate(trips_for_v, list_key, dirty_key, rec, kind):
    """Finds & removes an existing duplicate entry across ALL trips of a vehicle.
    Matches normalized fingerprint first, then manual/legacy fallback (never overriding conflicting fingerprints).
    """
    rec_fp = _norm_reconcile_fp(rec.get("fingerprint"))
    rec_date = str(rec.get("date") or "")[:10]
    rec_amt = safe_float(rec.get("amount"))
    rec_liters = safe_float(rec.get("liters"))
    rec_place = _norm_reconcile_place(rec.get("place"))

    if rec_fp:
        for t_data in trips_for_v:
            lst = t_data[list_key]
            for i, entry in enumerate(lst):
                if _norm_reconcile_fp(entry.get("fingerprint")) == rec_fp:
                    removed = lst.pop(i)
                    t_data[dirty_key] = True
                    return t_data, removed

    for t_data in trips_for_v:
        lst = t_data[list_key]
        for i, entry in enumerate(lst):
            if kind == "FASTAG" and str(entry.get("place") or "").strip().upper() == "MANUAL_LUMPSUM":
                continue
            if kind == "DIESEL" and str(entry.get("category") or "").strip().lower() != "diesel":
                continue
            entry_fp = _norm_reconcile_fp(entry.get("fingerprint"))
            if entry_fp and rec_fp and entry_fp != rec_fp:
                continue
            if str(entry.get("date") or "")[:10] != rec_date:
                continue
            if abs(safe_float(entry.get("amount")) - rec_amt) >= 0.01:
                continue

            if kind == "FASTAG":
                if _norm_reconcile_place(entry.get("place")) == rec_place:
                    removed = lst.pop(i)
                    t_data[dirty_key] = True
                    return t_data, removed
            else:
                entry_liters = safe_float(entry.get("liters"))
                liters_match = abs(entry_liters - rec_liters) < 0.1 or entry_liters == 0.0
                place_match = bool(rec_place) and _norm_reconcile_place(entry.get("place")) == rec_place
                if liters_match or place_match:
                    removed = lst.pop(i)
                    t_data[dirty_key] = True
                    return t_data, removed

    return None, None


def _upsert_trip_finance_field(cursor, trip_id, col_name, payload_json, extra_cols=None):
    if extra_cols:
        col_sql = ", ".join(f"{col_name} = %s" if k == col_name else f"{k} = %s" for k in [col_name, *extra_cols.keys()])
        vals = [payload_json, *extra_cols.values(), trip_id]
        cursor.execute(f"UPDATE trip_finances SET {col_sql} WHERE trip_id = %s;", tuple(vals))
        if cursor.rowcount == 0:
            all_cols = ["trip_id", col_name, *extra_cols.keys()]
            placeholders = ", ".join(["%s"] * len(all_cols))
            cursor.execute(
                f"INSERT INTO trip_finances ({', '.join(all_cols)}) VALUES ({placeholders});",
                (trip_id, payload_json, *extra_cols.values()),
            )
    else:
        cursor.execute(f"UPDATE trip_finances SET {col_name} = %s WHERE trip_id = %s;", (payload_json, trip_id))
        if cursor.rowcount == 0:
            cursor.execute(
                f"INSERT INTO trip_finances (trip_id, {col_name}) VALUES (%s, %s);",
                (trip_id, payload_json),
            )


# UNIFIED RECONCILER WITH NEXT-TRIP PRIORITY & GLOBAL DUPLICATE OVERWRITE
@app.post("/reconcile/upload-statements")
async def reconcile_statements(
    request: Request,
    statement_type: str = Form(...),
    files: List[UploadFile] = File(...)
):
    current_user = get_current_user(request)
    conn = get_db_connection()
    cursor = conn.cursor()

    summary = {
        "statement_type": statement_type,
        "files_processed": len(files),
        "records_parsed": 0,
        "entries_added": 0,
        "duplicates_overwritten": 0,
        "duplicates_found": 0,
        "duplicates_skipped": 0,
        "unmatched_records": 0,
        "unmatched_vehicles": {},
        "overwritten_details": [],
        "parse_errors": [],
        "message": "",
    }

    try:
        cursor.execute("""
            SELECT t.trip_id, t.vehicle_number, t.trip_start_date, t.actual_delivery_date,
                   tf.fastag_details, tf.driver_hisaab_entries, tf.advance_details
            FROM trips t
            LEFT JOIN trip_finances tf ON t.trip_id = tf.trip_id
            ORDER BY t.trip_id ASC;
        """)
        trip_rows = cursor.fetchall()

        all_records = []
        parse_errors = []
        for file in files:
            file_bytes = await file.read()
            parsed, errs = parse_vendor_file_detailed(file_bytes, file.filename or "statement")
            all_records.extend(parsed)
            parse_errors.extend(errs)

        summary["records_parsed"] = len(all_records)
        summary["parse_errors"] = parse_errors

        trip_cache = {}
        vehicle_trips = {}
        for t in trip_rows:
            t_trip_id, t_veh, t_start, t_deliv, f_tag, d_hisaab, d_adv = t
            fastag_list = json.loads(f_tag) if isinstance(f_tag, str) else (list(f_tag) if f_tag else [])
            hisaab_list = json.loads(d_hisaab) if isinstance(d_hisaab, str) else (list(d_hisaab) if d_hisaab else [])
            adv_list = json.loads(d_adv) if isinstance(d_adv, str) else (list(d_adv) if d_adv else [])

            t_data = {
                "trip_id": t_trip_id,
                "vehicle": t_veh,
                "start": str(t_start)[:10] if t_start else "1970-01-01",
                "deliv": str(t_deliv)[:10] if t_deliv else None,
                "fastag_list": fastag_list,
                "hisaab_list": hisaab_list,
                "adv_list": adv_list,
                "dirty_fastag": False,
                "dirty_hisaab": False,
                "dirty_adv": False,
            }
            trip_cache[t_trip_id] = t_data

            veh_clean = clean_vehicle(t_veh)
            if veh_clean:
                vehicle_trips.setdefault(veh_clean, []).append(t_data)

        for veh_clean in vehicle_trips:
            vehicle_trips[veh_clean].sort(key=lambda x: (x["start"], x["trip_id"]))

        for rec in all_records:
            veh = rec.get("vehicle")
            rec_date = str(rec.get("date") or "")[:10] or datetime.now().strftime("%Y-%m-%d")
            fp = rec.get("fingerprint")
            rec_type = rec.get("type")

            trips_for_v = []
            if veh:
                v_clean = clean_vehicle(veh)
                if v_clean:
                    for db_veh, t_list in vehicle_trips.items():
                        if is_vehicle_match(v_clean, db_veh):
                            trips_for_v.extend(t_list)
                    trips_for_v.sort(key=lambda x: (x["start"], x["trip_id"]))

            target_trip = _find_target_trip_for_record(trips_for_v, rec_date)

            # 1. FASTAG TOLLS ALLOCATION (GLOBAL DUPLICATE OVERWRITE ACROSS ALL TRIPS OF VEHICLE)
            if rec_type == "FASTAG":
                if not target_trip:
                    summary["unmatched_records"] += 1
                    u_key = str(veh or "UNKNOWN").strip() or "UNKNOWN"
                    u_stat = summary["unmatched_vehicles"].setdefault(u_key, {"count": 0, "total": 0.0})
                    u_stat["count"] += 1
                    u_stat["total"] = round(u_stat["total"] + safe_float(rec.get("amount")), 2)
                    continue

                old_trip, _removed = _pop_global_duplicate(
                    trips_for_v, "fastag_list", "dirty_fastag", rec, "FASTAG"
                )
                target_trip["fastag_list"].append({
                    "date": rec_date,
                    "txn_time": rec.get("txn_time"),
                    "acct_time": rec.get("acct_time"),
                    "place": rec.get("place"),
                    "amount": rec.get("amount"),
                    "balance": rec.get("balance"),
                    "fingerprint": fp,
                })
                target_trip["fastag_list"].sort(key=_chronological_sort_key)
                target_trip["dirty_fastag"] = True

                if old_trip is not None:
                    summary["duplicates_overwritten"] += 1
                    summary["duplicates_found"] += 1
                    summary["overwritten_details"].append({
                        "vehicle": target_trip["vehicle"] or clean_vehicle(veh),
                        "type": "FASTAG",
                        "date": rec_date,
                        "amount": safe_float(rec.get("amount")),
                        "place": rec.get("place"),
                        "old_trip_id": old_trip["trip_id"],
                        "new_trip_id": target_trip["trip_id"],
                        "reason": "Duplicate found — old entry removed & overwritten on correct trip",
                    })
                else:
                    summary["entries_added"] += 1

            # 2. DIESEL LOGS ALLOCATION (GLOBAL DUPLICATE OVERWRITE ACROSS ALL TRIPS OF VEHICLE)
            elif rec_type == "DIESEL":
                if not target_trip:
                    summary["unmatched_records"] += 1
                    u_key = str(veh or "UNKNOWN").strip() or "UNKNOWN"
                    u_stat = summary["unmatched_vehicles"].setdefault(u_key, {"count": 0, "total": 0.0})
                    u_stat["count"] += 1
                    u_stat["total"] = round(u_stat["total"] + safe_float(rec.get("amount")), 2)
                    continue

                old_trip, _removed = _pop_global_duplicate(
                    trips_for_v, "hisaab_list", "dirty_hisaab", rec, "DIESEL"
                )
                liters_val = safe_float(rec.get("liters"))
                target_trip["hisaab_list"].append({
                    "date": rec_date,
                    "txn_time": rec.get("txn_time"),
                    "category": "Diesel",
                    "amount": rec.get("amount"),
                    "liters": liters_val,
                    "place": rec.get("place"),
                    "reason": f"Fuel: {liters_val} Ltrs at {rec.get('place')}",
                    "fingerprint": fp,
                })
                target_trip["hisaab_list"].sort(key=_chronological_sort_key)
                target_trip["dirty_hisaab"] = True

                if old_trip is not None:
                    summary["duplicates_overwritten"] += 1
                    summary["duplicates_found"] += 1
                    summary["overwritten_details"].append({
                        "vehicle": target_trip["vehicle"] or clean_vehicle(veh),
                        "type": "DIESEL",
                        "date": rec_date,
                        "amount": safe_float(rec.get("amount")),
                        "place": rec.get("place"),
                        "old_trip_id": old_trip["trip_id"],
                        "new_trip_id": target_trip["trip_id"],
                        "reason": "Duplicate found — old entry removed & overwritten on correct trip",
                    })
                else:
                    summary["entries_added"] += 1

            # 3. EMPLOYEE / CARD EXPENSES (OMNI & I-FLEET)
            elif rec_type == "EMPLOYEE_EXPENSE":
                emp_name = rec.get("employee") or "Office Staff"
                cat = rec.get("category") or "Miscellaneous"
                act_type = rec.get("action_type") or "DISBURSED"

                try:
                    cursor.execute("""
                        INSERT INTO employee_ledger (transaction_date, employee_name, transaction_type, amount, vehicle_number, trip_id, expense_category, recipient_name, raw_notes, source_file)
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
                    """, (
                        rec_date, emp_name, act_type, rec["amount"],
                        target_trip["vehicle"] if target_trip else rec.get("vehicle"),
                        target_trip["trip_id"] if target_trip else None,
                        cat, rec.get("place"), rec.get("raw_notes"), rec.get("source_file")
                    ))
                    summary["entries_added"] += 1
                except Exception as ex:
                    traceback.print_exc()
                    print("Ledger insert error:", ex)

                if target_trip and act_type == "DISBURSED":
                    if cat == "Advance":
                        al = target_trip["adv_list"]
                        al.append({
                            "date": rec_date,
                            "amount": rec["amount"],
                            "source": f"Paid by {emp_name} ({rec.get('place', '')})"
                        })
                        al.sort(key=lambda x: str(x.get("date") or ""))
                        target_trip["dirty_adv"] = True
                    else:
                        hl = target_trip["hisaab_list"]
                        hl.append({
                            "date": rec_date,
                            "category": cat,
                            "amount": rec["amount"],
                            "liters": 0.0,
                            "place": rec.get("place", ""),
                            "reason": f"{rec.get('remarks', '')} (Card by {emp_name})"
                        })
                        hl.sort(key=_chronological_sort_key)
                        target_trip["dirty_hisaab"] = True
            else:
                summary["unmatched_records"] += 1
                u_key = str(veh or "UNKNOWN").strip() or "UNKNOWN"
                u_stat = summary["unmatched_vehicles"].setdefault(u_key, {"count": 0, "total": 0.0})
                u_stat["count"] += 1
                u_stat["total"] = round(u_stat["total"] + safe_float(rec.get("amount")), 2)

        for t_id, t_data in trip_cache.items():
            if t_data["dirty_fastag"]:
                _upsert_trip_finance_field(cursor, t_id, "fastag_details", json.dumps(t_data["fastag_list"]))
            if t_data["dirty_hisaab"]:
                _upsert_trip_finance_field(cursor, t_id, "driver_hisaab_entries", json.dumps(t_data["hisaab_list"]))
            if t_data["dirty_adv"]:
                total_adv = sum(safe_float(a.get("amount", 0)) for a in t_data["adv_list"])
                _upsert_trip_finance_field(
                    cursor, t_id, "advance_details", json.dumps(t_data["adv_list"]),
                    extra_cols={"adv_amt": total_adv},
                )

        summary["message"] = (
            f"Parsed {summary['records_parsed']} row(s): "
            f"imported {summary['entries_added']} new, "
            f"{summary['duplicates_overwritten']} duplicate(s) overwritten"
        )
        if summary["unmatched_records"] > 0:
            summary["message"] += f", {summary['unmatched_records']} unmatched"
        if summary["parse_errors"]:
            summary["message"] += f" ({len(summary['parse_errors'])} parse error(s))"

        try:
            cursor.execute(
                "INSERT INTO activity_logs (action, details, username) VALUES (%s, %s, %s)",
                (f"{statement_type} Reconcile", summary["message"], current_user),
            )
        except Exception:
            cursor.execute(
                "INSERT INTO activity_logs (action, details) VALUES (%s, %s)",
                ("Reconcile Sync", summary["message"]),
            )

        conn.commit()
        return {"status": "Success", "summary": summary}
    except Exception as e:
        traceback.print_exc()
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cursor.close()
        conn.close()