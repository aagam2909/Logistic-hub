import React, { useState, useEffect, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import axios from 'axios';
import { Printer, ArrowLeft, Loader2, Receipt, FileText, PlusCircle, X, Trash2, Save } from 'lucide-react';
import ActivityLog from '../utils/ActivityLog';
import { checkBillNoDuplicate } from '../utils/billCheck';
import { useA4Print } from '../utils/printStyles';
import { MapContainer, TileLayer, Marker } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';

delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png',
  iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
});

const API_BASE = import.meta.env.VITE_API_URL;

function formatDate(dateStr) {
  if (!dateStr) return '-';
  const s = String(dateStr).slice(0, 10);
  const parts = s.split('-');
  return parts.length === 3 ? `${parts[2]}-${parts[1]}-${parts[0]}` : s;
}

function numberToWords(num) {
    const rounded = Math.round(parseFloat(num || 0));
    if (!rounded || isNaN(rounded) || rounded === 0) return "ZERO ONLY";
    const a = ['', 'ONE ', 'TWO ', 'THREE ', 'FOUR ', 'FIVE ', 'SIX ', 'SEVEN ', 'EIGHT ', 'NINE ', 'TEN ', 'ELEVEN ', 'TWELVE ', 'THIRTEEN ', 'FOURTEEN ', 'FIFTEEN ', 'SIXTEEN ', 'SEVENTEEN ', 'EIGHTEEN ', 'NINETEEN '];
    const b = ['', '', 'TWENTY', 'THIRTY', 'FORTY', 'FIFTY', 'SIXTY', 'SEVENTY', 'EIGHTY', 'NINETY'];
    const n = ('000000000' + rounded).substr(-9).match(/^(\d{2})(\d{2})(\d{2})(\d{1})(\d{2})$/);
    if (!n) return "ZERO ONLY";
    let str = '';
    str += (n[1] != 0) ? (a[Number(n[1])] || b[n[1][0]] + ' ' + a[n[1][1]]) + 'CRORE ' : '';
    str += (n[2] != 0) ? (a[Number(n[2])] || b[n[2][0]] + ' ' + a[n[2][1]]) + 'LAKH ' : '';
    str += (n[3] != 0) ? (a[Number(n[3])] || b[n[3][0]] + ' ' + a[n[3][1]]) + 'THOUSAND ' : '';
    str += (n[4] != 0) ? (a[Number(n[4])] || b[n[4][0]] + ' ' + a[n[4][1]]) + 'HUNDRED ' : '';
    str += (n[5] != 0) ? ((str != '') ? 'AND ' : '') + (a[Number(n[5])] || b[n[5][0]] + ' ' + a[n[5][1]]) + 'ONLY' : 'ONLY';
    return str;
}

function TripDetails() {
  const params = useParams();
  const actualId = params.id || params.tripId || params.trip_id || Object.values(params)[0];

  const [trip, setTrip] = useState(null);
  const [loading, setLoading] = useState(true);
  
  const [viewType, setViewType] = useState('receipt'); 
  const [localInvoiceNo, setLocalInvoiceNo] = useState('');
  const [billNoError, setBillNoError] = useState('');
  const [savingBillNo, setSavingBillNo] = useState(false);
  const [billNoSavedMsg, setBillNoSavedMsg] = useState('');
  const [localBillDate, setLocalBillDate] = useState('');
  const [billPartyName, setBillPartyName] = useState('');
  const [billPartyGst, setBillPartyGst] = useState('');
  const [billPartyCity, setBillPartyCity] = useState('');
  const [partyList, setPartyList] = useState([]);

  const [activeCharges, setActiveCharges] = useState({ loading: false, holding: false, gst: false, bill_no: false });
  const [finance, setFinance] = useState({ 
    freight_amount: 0, tds: 0, finance_remarks: '', loading_charge: 0, gst: 0, holding_charge: 0, extra_deduction: 0,
    total_km: 0, driver_advance: 0, driver_remaining: 0, driver_total: 0, diesel_liters_needed: 0, fastag_estimate: 0,
    advance_details: [], fastag_details: [], bill_no: '', bank_account: '', 
    gst_enabled: false, include_loading_in_gst: false, include_holding_in_gst: false
  });

  const [hisaabEntries, setHisaabEntries] = useState([]);
  const receiptRef = useRef(null);

  const handlePrint = useA4Print({ contentRef: receiptRef });

  useEffect(() => {
    if (actualId) fetchTripDetails();
    axios.get(`${API_BASE}/parties`)
      .then(res => setPartyList(Array.isArray(res.data) ? res.data : []))
      .catch(() => {});
  }, [actualId]);

  useEffect(() => {
    if (!trip?.trip_id) return;
    const timer = setTimeout(async () => {
      const check = await checkBillNoDuplicate(API_BASE, localInvoiceNo, trip.trip_id);
      setBillNoError(check.exists ? check.message : '');
    }, 300);
    return () => clearTimeout(timer);
  }, [localInvoiceNo, trip?.trip_id]);

  const handleSaveBillNo = async () => {
    if (!trip?.trip_id) return;
    setBillNoSavedMsg('');
    setSavingBillNo(true);
    try {
      const res = await axios.put(`${API_BASE}/finances/${trip.trip_id}/bill-no`, { bill_no: localInvoiceNo });
      const saved = res.data?.bill_no || '';
      setLocalInvoiceNo(saved);
      setFinance(prev => ({ ...prev, bill_no: saved }));
      setActiveCharges(prev => ({ ...prev, bill_no: !!saved }));
      setBillNoError('');
      setBillNoSavedMsg('Saved!');
      setTimeout(() => setBillNoSavedMsg(''), 2500);
    } catch (err) {
      const msg = err.response?.data?.detail || 'Failed to save bill number.';
      setBillNoError(msg);
      alert(msg);
    } finally {
      setSavingBillNo(false);
    }
  };

  const fetchTripDetails = async () => {
    try {
      const res = await axios.get(`${API_BASE}/trips/details/${actualId}`);
      const tripData = res.data;
      setTrip(tripData);
      setBillPartyName(tripData.party_name || '');
      setBillPartyGst(tripData.party_gst || '');
      setBillPartyCity(tripData.destination_city ? `${tripData.destination_city.toUpperCase()}, RAJ.` : 'JAIPUR, RAJ.');
      setLocalInvoiceNo(tripData.bill_no || '');
      setLocalBillDate(tripData.trip_start_date || new Date().toISOString().split('T')[0]);

      const parsedAdvances = tripData.advance_details ? (typeof tripData.advance_details === 'string' ? JSON.parse(tripData.advance_details) : tripData.advance_details) : [];
      const parsedFastag = tripData.fastag_details ? (typeof tripData.fastag_details === 'string' ? JSON.parse(tripData.fastag_details) : tripData.fastag_details) : [];

      const gstActive = Boolean(tripData.gst_enabled);
      const incLoadingGst = Boolean(tripData.include_loading_in_gst);
      const incHoldingGst = Boolean(tripData.include_holding_in_gst);

      const km = parseFloat(tripData.total_km) || 0;
      const mileage = parseFloat(tripData.mileage) || 5.5;
      
      setFinance({
        freight_amount: tripData.freight_amount || 0, loading_charge: tripData.loading_charge || 0, gst: tripData.gst || 0, holding_charge: tripData.holding_charge || 0,
        tds: tripData.tds || 0, extra_deduction: tripData.extra_deduction || 0, finance_remarks: tripData.finance_remarks || '',
        total_km: km, driver_advance: tripData.driver_advance || 0, driver_remaining: tripData.driver_remaining || 0, driver_total: tripData.driver_total || 0,
        diesel_liters_needed: parseFloat(tripData.diesel_liters_needed) || (km > 0 ? (km / mileage).toFixed(2) : 0), 
        fastag_estimate: parseFloat(tripData.fastag_estimate) || (km * 5.75),
        advance_details: parsedAdvances, fastag_details: parsedFastag,
        bill_no: tripData.bill_no || '', bank_account: tripData.bank_account || '', gst_enabled: gstActive, include_loading_in_gst: incLoadingGst, include_holding_in_gst: incHoldingGst
      });
      setActiveCharges({ loading: parseFloat(tripData.loading_charge || 0) > 0, holding: parseFloat(tripData.holding_charge || 0) > 0, gst: Boolean(tripData.gst_enabled), bill_no: !!tripData.bill_no });

      try {
        const hisaabRes = await axios.get(`${API_BASE}/trips/${actualId}/driver-hisaab`);
        setHisaabEntries(Array.isArray(hisaabRes.data) ? hisaabRes.data : []);
      } catch (err) { setHisaabEntries([]); }
    } catch (err) { alert("Failed to load trip details."); } finally { setLoading(false); }
  };

  if (loading) return <div className="flex h-[80vh] items-center justify-center text-gray-500"><Loader2 className="h-8 w-8 animate-spin mr-2" /> Loading Details...</div>;
  if (!trip) return <div className="flex h-[80vh] items-center justify-center text-rose-500 font-bold">Trip Not Found</div>;

  const manualFastagEntry = (finance.fastag_details || []).find(f => f.place === 'MANUAL_LUMPSUM') || { amount: '' };
  const excelFastagLogs = (finance.fastag_details || []).filter(f => f.place !== 'MANUAL_LUMPSUM');
  const totalFastagActual = (finance.fastag_details || []).reduce((s, f) => s + parseFloat(f.amount || 0), 0);

  const freight = parseFloat(finance.freight_amount || 0);
  const loadingCharge = activeCharges.loading ? parseFloat(finance.loading_charge || 0) : 0;
  const holdingCharge = activeCharges.holding ? parseFloat(finance.holding_charge || 0) : 0;
  const gstAmount = parseFloat(finance.gst || 0);
  const totalAdvances = (finance.advance_details || []).reduce((sum, adv) => sum + parseFloat(adv.amount || 0), 0);
  const tdsAmount = parseFloat(finance.tds || 0);
  const extraDeduction = parseFloat(finance.extra_deduction || 0);

  const exactBillTotalFreight = freight + loadingCharge + holdingCharge; 
  const finalTotalAmount = exactBillTotalFreight + gstAmount;

  const rawBalance = finalTotalAmount - (totalAdvances + tdsAmount + extraDeduction);
  const balancePayment = (trip?.amount_cleared || rawBalance <= 0) ? 0.00 : rawBalance;

  const tripKm = parseFloat(finance.total_km || trip.total_km || 0);
  const driverAdvAuto = parseFloat(trip.driver_advance) || (tripKm * 3.5);
  const driverAdvRoundOff = driverAdvAuto <= 0 ? 0 : Math.floor((driverAdvAuto / 500) + 0.5) * 500;
  const hisaabAdvPaid = (hisaabEntries || []).reduce((sum, item) => {
    if (!item || typeof item !== 'object') return sum;
    const cat = String(item.category || '').trim().toLowerCase();
    if (cat === 'driver advance' || cat === 'advance' || cat === 'driver_advance') {
      return sum + (parseFloat(item.amount) || 0);
    }
    if (cat === 'miscellaneous') {
      const text = `${item.reason || ''} ${item.place || ''}`.trim();
      if (/\bADV(?:\.|ANCE\b|\b)/i.test(text)) {
        return sum + (parseFloat(item.amount) || 0);
      }
    }
    return sum;
  }, 0);
  const syncedDriverAdvPaid = hisaabAdvPaid > 0
    ? parseFloat(hisaabAdvPaid.toFixed(2))
    : (trip.driver_paid ? driverAdvRoundOff : 0);
  const syncedDriverAdvPending = parseFloat((driverAdvRoundOff - syncedDriverAdvPaid).toFixed(2));

  const gstHalf = (gstAmount / 2).toFixed(2);
  const isIGST = trip?.source_city?.toLowerCase() !== trip?.destination_city?.toLowerCase(); 
  const isGstEnabled = finance.gst_enabled;
  
  const currentOwner = trip?.owner_name?.toUpperCase() || '';
  const isJFC = currentOwner === 'JFC'; 
  const activeCompanyCode = isJFC ? 'JFC' : 'JTA';

  const companyDetails = {
      JTA: { name: "JAIPUR TRANSPORT AGENCY", address: "K-13 GRAM ASARPUR, GOPALPURA BY PASS\nNARAYAN VIHAR, JAIPUR-302026", gst: "08AEOPJ8154L2ZT", pan: "AEOPJ8154L", email: "rohit_jain_2006@yahoo.com", phone: "9351925015, 9314111968" },
      JFC: { name: "JAIN FREIGHT CARRIER", address: "K-13 GRAM ASARPUR, GOPALPURA BY PASS\nNARAYAN VIHAR, JAIPUR-302026", gst: "08AEOPJ8154L2ZT", pan: "AEOPJ8154L", email: "rohit_jain_2006@yahoo.com", phone: "9351925015, 9314111968" }
  };
  const currentComp = companyDetails[activeCompanyCode];

  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto space-y-6">
      
      <div className="print:hidden flex flex-col lg:flex-row justify-between items-stretch gap-4 bg-white p-4 rounded-xl shadow-sm border border-gray-200">
         <div className="flex items-center gap-3 w-full lg:flex-1">
             <Link to={trip.actual_delivery_date ? "/trip-history" : "/trips"} className="p-2 bg-gray-100 hover:bg-gray-200 rounded-lg transition text-gray-600 shrink-0">
                <ArrowLeft className="h-5 w-5"/>
             </Link>
             <div className="flex flex-col justify-center">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-800 break-all text-sm md:text-base leading-tight">{trip.tracking_number}</span>
                    <span className="shrink-0 px-2 py-0.5 rounded text-[10px] font-bold border bg-slate-50 text-slate-600 border-slate-200 uppercase tracking-wider shadow-sm">Read-Only</span>
                </div>
             </div>
         </div>

         <div className="flex flex-row items-center gap-2 w-full lg:w-auto bg-gray-100 p-1.5 rounded-xl shrink-0 h-full">
             <button onClick={() => setViewType('receipt')} className={`flex-1 lg:flex-none flex items-center justify-center gap-2 px-5 py-3 md:py-2 h-full rounded-lg font-bold transition cursor-pointer ${viewType === 'receipt' ? 'bg-white text-slate-900 shadow-sm border border-gray-200' : 'text-gray-500 hover:text-slate-700'}`}><Receipt className="h-4 w-4"/> Internal Receipt</button>
             <button onClick={() => setViewType('bill')} className={`flex-1 lg:flex-none flex items-center justify-center gap-2 px-5 py-3 md:py-2 h-full rounded-lg font-bold transition cursor-pointer ${viewType === 'bill' ? 'bg-blue-600 text-white shadow-sm' : 'text-gray-500 hover:text-slate-700'}`}><FileText className="h-4 w-4"/> View Client Bill</button>
         </div>
      </div>

      <div className="print:hidden flex flex-col sm:flex-row justify-between items-start sm:items-center bg-white p-4 rounded-xl shadow-sm border border-gray-200 gap-4">
          <div className="flex flex-wrap items-center gap-4 w-full sm:w-auto">
              <div className="flex items-center gap-2">
                  <label className="font-bold text-gray-600 text-sm">Billing Company:</label>
                  <div className="bg-gray-100 px-3 py-2 rounded-lg text-sm font-bold text-slate-800 border border-gray-200 flex items-center gap-2 flex-wrap">
                      {currentComp.name} <span className="bg-emerald-100 text-emerald-800 text-[9px] px-1.5 py-0.5 rounded font-black tracking-wider uppercase shrink-0">Auto-Assigned</span>
                  </div>
              </div>

              {viewType === 'bill' && (
                  <>
                      <div className="flex flex-col gap-1">
                          <div className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border ${billNoError ? 'bg-rose-50 border-rose-300' : 'bg-blue-50 border-blue-100'}`}>
                              <label className="font-bold text-blue-900 text-sm whitespace-nowrap">Invoice No:</label>
                              <input type="text" placeholder="Leave blank" className={`bg-white border rounded px-2 py-1 text-sm font-bold outline-none w-28 ${billNoError ? 'border-rose-400 text-rose-700' : 'border-blue-200 text-blue-900 focus:border-blue-500'}`} value={localInvoiceNo} onChange={(e) => { setLocalInvoiceNo(e.target.value); setBillNoSavedMsg(''); }} />
                              <button type="button" onClick={handleSaveBillNo} disabled={savingBillNo || !!billNoError} className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white text-xs font-bold px-2.5 py-1 rounded cursor-pointer transition">
                                  <Save className="h-3.5 w-3.5" /> {savingBillNo ? '...' : 'Save'}
                              </button>
                              {billNoSavedMsg && <span className="text-xs font-bold text-emerald-600">{billNoSavedMsg}</span>}
                          </div>
                          {billNoError && <span className="text-xs font-bold text-rose-600">{billNoError}</span>}
                      </div>
                      <div className="flex items-center gap-2 bg-blue-50 px-3 py-1.5 rounded-lg border border-blue-100">
                          <label className="font-bold text-blue-900 text-sm whitespace-nowrap">Date:</label>
                          <input type="date" className="bg-white border border-blue-200 rounded px-2 py-1 text-sm font-bold text-blue-900 outline-none focus:border-blue-500" value={localBillDate} onChange={(e) => setLocalBillDate(e.target.value)} />
                      </div>
                  </>
              )}
          </div>

          <button onClick={handlePrint} className="w-full sm:w-auto shrink-0 flex items-center justify-center gap-2 bg-slate-100 text-slate-700 px-6 py-2.5 rounded-xl font-bold hover:bg-slate-200 transition cursor-pointer"><Printer className="h-5 w-5"/> Print Document</button>
      </div>

      <div className="bg-white shadow-lg border border-gray-200 rounded-2xl overflow-hidden print:shadow-none print:border-none print:rounded-none print:overflow-visible">
        <div ref={receiptRef} className="print-sheet-container p-8 print:p-0 bg-white flex justify-center">
          
          {viewType === 'receipt' && (
            <div className="w-full max-w-3xl">
              <div className="border-b-2 border-slate-900 pb-6 mb-8 flex justify-between items-end">
                  <div>
                    <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight uppercase">{currentComp.name}</h1>
                    <p className="text-gray-500 mt-1 font-medium text-sm">Logistics & Transportation Services</p>
                  </div>
                  <div className="text-right">
                    <h2 className="text-xl font-bold text-gray-800">FREIGHT RECEIPT</h2>
                    <p className="text-sm font-semibold text-gray-500 mt-1">TRK: {trip.tracking_number}</p>
                    {activeCharges.bill_no && finance.bill_no && (<p className="text-sm font-bold text-blue-700 mt-1 uppercase tracking-wide">BILL NO: {finance.bill_no}</p>)}
                  </div>
              </div>
              
              <div className="grid grid-cols-2 gap-8 mb-6 text-sm">
                  <div className="space-y-3">
                    <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Date of Dispatch:</span> <span className="font-bold">{formatDate(trip.trip_start_date)}</span></div>
                    <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Vehicle No:</span> <span className="font-bold text-base">{trip.vehicle_number}</span></div>
                    <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Route:</span> <span className="font-bold">{trip.source_city} → {trip.destination_city}</span></div>
                    <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Bank Account:</span> <span className="font-bold text-blue-700">{finance.bank_account || 'N/A'}</span></div>
                  </div>
                  <div className="space-y-3">
                    <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Billed To (Party):</span> <span className="font-bold">{trip.party_name || 'N/A'}</span></div>
                    <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Owner Name:</span> <span className="font-bold">{trip.owner_name || 'N/A'}</span></div>
                    <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">GTA Name:</span> <span className="font-bold">{trip.gta_name || 'N/A'}</span></div>
                    <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">LR / Bilty No:</span> <span className="font-bold">{trip.lr_no || 'N/A'}</span></div>
                  </div>
              </div>

              <h3 className="font-bold text-base mb-4 text-slate-800 uppercase tracking-wide border-b pb-2">Financial Settlement</h3>
              <div className="grid grid-cols-2 gap-x-12 gap-y-6">
                  <div>
                    <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3">Additions (+)</h4>
                    <div className="flex justify-between items-center border-b border-gray-100 pb-2 mb-2"><span className="text-sm font-semibold text-gray-700">Total Freight (₹)</span><span className="font-bold text-slate-800">₹{finance.freight_amount || 0}</span></div>
                    
                    <div className="border-b border-gray-100 pb-2 mb-2">
                      <div className="flex justify-between items-center"><span className="text-sm font-semibold text-gray-700">Loading/Unloading</span>{activeCharges.loading ? <span className="font-bold text-slate-800">₹{finance.loading_charge}</span> : <span className="text-gray-400">Excluded</span>}</div>
                      {activeCharges.loading && finance.include_loading_in_gst && <span className="text-[11px] text-emerald-600 font-bold block mt-0.5">(Included in GST)</span>}
                    </div>

                    <div className="border-b border-gray-100 pb-2 mb-2">
                      <div className="flex justify-between items-center"><span className="text-sm font-semibold text-gray-700">Rate Difference</span>{activeCharges.holding ? <span className="font-bold text-slate-800">₹{finance.holding_charge}</span> : <span className="text-gray-400">Excluded</span>}</div>
                      {activeCharges.holding && finance.include_holding_in_gst && <span className="text-[11px] text-emerald-600 font-bold block mt-0.5">(Included in GST)</span>}
                    </div>

                    <div className="flex justify-between items-center border-b border-gray-100 pb-2 mb-2"><span className="text-sm font-bold text-gray-900">GST (18%)</span>{finance.gst_enabled ? <span className="font-bold text-emerald-600">₹{finance.gst}</span> : <span className="text-gray-400">Unchecked</span>}</div>
                    <div className="border-b border-gray-100 pb-2">
                      <div className="flex justify-between items-center gap-2">
                        <span className="text-sm font-semibold text-gray-700">Bill Number</span>
                        <div className="flex items-center gap-1.5 print:hidden">
                          <input type="text" placeholder="Enter bill no" className={`border p-1 rounded w-28 text-sm font-bold outline-none ${billNoError ? 'border-rose-400 text-rose-700 bg-rose-50' : 'border-gray-300 text-blue-700 focus:border-blue-500'}`} value={localInvoiceNo} onChange={(e) => { setLocalInvoiceNo(e.target.value); setBillNoSavedMsg(''); }} />
                          <button type="button" onClick={handleSaveBillNo} disabled={savingBillNo || !!billNoError} className="bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white text-xs font-bold px-2 py-1 rounded cursor-pointer transition">{savingBillNo ? '...' : 'Save'}</button>
                        </div>
                        <span className="hidden print:inline font-bold text-blue-700">{finance.bill_no || 'Excluded'}</span>
                      </div>
                      {billNoError && <p className="text-xs font-bold text-rose-600 mt-1 text-right print:hidden">{billNoError}</p>}
                      {billNoSavedMsg && <p className="text-xs font-bold text-emerald-600 mt-1 text-right print:hidden">{billNoSavedMsg}</p>}
                    </div>
                  </div>

                  <div>
                    <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3">Deductions (-)</h4>
                    <div className="border-b border-gray-100 pb-2 mb-2">
                       <div className="flex justify-between items-center mb-2"><span className="text-sm font-semibold text-gray-700">Advance Received</span></div>
                       {finance.advance_details.map((adv, idx) => (
                          <div key={idx} className="flex justify-between items-center mb-1 gap-2 text-sm">
                             <span className="text-gray-500 w-[110px]">{formatDate(adv.date)}</span>
                             <span className="font-bold text-rose-600">₹{adv.amount || 0}</span>
                          </div>
                       ))}
                       {finance.advance_details.length === 0 && <span className="text-xs text-gray-400 italic">No advances logged</span>}
                    </div>
                    <div className="flex justify-between items-center border-b border-gray-100 pb-2 mb-2"><span className="text-sm font-semibold text-gray-700">TDS (₹)</span><span className="font-bold text-rose-600">₹{finance.tds || 0}</span></div>
                    <div className="flex justify-between items-center border-b border-gray-100 pb-2"><span className="text-sm font-semibold text-gray-700">Extra Deduction</span><span className="font-bold text-rose-600">₹{finance.extra_deduction || 0}</span></div>
                  </div>
                  
                  <div className="col-span-2 mt-4 p-4 border-2 border-slate-900 rounded-lg flex justify-between items-center bg-emerald-50/30"><span className="font-extrabold text-lg text-slate-900">NET BALANCE PAYABLE</span><span className="font-extrabold text-2xl text-emerald-600">₹{balancePayment.toFixed(2)}</span></div>
              </div>

              {trip.finance_remarks && (
                  <div className="mt-4"><span className="block text-xs font-semibold text-gray-500 mb-1">Remarks / Payment Notes:</span><p className="text-sm font-medium text-gray-800 bg-gray-50 p-3 rounded-lg border border-gray-100 print:bg-transparent print:border-0 print:p-0">{trip.finance_remarks}</p></div>
              )}

              <h3 className="font-bold text-base mb-4 mt-8 text-slate-800 uppercase tracking-wide border-b pb-2">Operational Tracking (Internal)</h3>
              <div className="grid grid-cols-2 gap-x-8 gap-y-4">
                  <div className="bg-gray-50 border border-gray-200 rounded-xl p-6 print:p-0 print:border-none">
                      <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3">Diesel & Fastag (Estimates)</h4>
                      <div className="flex justify-between items-center border-b border-gray-200 pb-2 mb-2">
                          <span className="text-sm font-semibold text-gray-700">Total KM Traveled</span>
                          <span className="font-bold text-slate-700">{finance.total_km || 0} KM</span>
                      </div>
                      <div className="flex justify-between items-center border-b border-gray-200 pb-2 mb-2">
                          <span className="text-sm font-semibold text-gray-700">Diesel Required (Est/Act)</span>
                          <span className="font-bold text-slate-900">{finance.diesel_liters_needed || 0} Liters</span>
                      </div>
                      <div className="flex justify-between items-center border-b border-gray-200 pb-2">
                          <span className="text-sm font-semibold text-gray-700">Fastag (Est/Act)</span>
                          <span className="font-bold text-slate-900">₹{finance.fastag_estimate || 0}</span>
                      </div>
                  </div>

                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-6 print:p-0 print:border-none">
                      <div className="flex justify-between items-center mb-3">
                          <h4 className="text-xs font-bold text-amber-800 uppercase tracking-wider">Actual Fastag Logs</h4>
                      </div>

                      {parseFloat(manualFastagEntry.amount) > 0 && (
                        <div className="flex justify-between items-center mb-3 bg-white p-2 rounded-lg border border-amber-200 print:bg-transparent print:border-none print:p-0">
                           <span className="text-xs font-bold text-slate-700">Manual Lumpsum Fastag</span>
                           <span className="font-bold text-rose-600 text-sm">₹{manualFastagEntry.amount}</span>
                        </div>
                      )}

                      {excelFastagLogs.map((f, idx) => (
                          <div key={idx} className="flex justify-between items-center mb-1.5 gap-2 text-sm">
                             <span className="text-gray-500 w-[95px]">{formatDate(f.date)}</span>
                             <span className="text-gray-700 flex-1">{f.place || 'Unknown Location'}</span>
                             <span className="font-bold text-rose-600">₹{f.amount || 0}</span>
                          </div>
                      ))}
                      {excelFastagLogs.length === 0 && <span className="text-xs text-gray-400 italic">No toll logs added</span>}
                      
                      <div className="flex justify-between items-center mt-3 pt-2 border-t border-amber-300">
                         <span className="text-sm font-extrabold text-amber-900">Total Actual Fastag</span>
                         <span className="font-extrabold text-rose-600">₹{totalFastagActual}</span>
                      </div>
                  </div>
              </div>

              <div className="mt-8 print:mt-4">
                  <h3 className="font-bold text-base mb-4 text-slate-800 uppercase tracking-wide border-b pb-2 flex justify-between items-center">
                      <span>Driver Settlement (Hisaab) Ledger</span>
                  </h3>

                  <div className="bg-blue-50/50 border border-blue-100 rounded-xl p-4 grid grid-cols-2 gap-x-8 gap-y-4 mb-6 text-sm">
                      <div className="flex justify-between items-center border-b border-gray-200 pb-2"><span className="font-semibold text-gray-700">Driver Advance (₹3.5/km)</span><span className="font-bold text-slate-900">₹{trip.driver_advance || 0}</span></div>
                      <div className="flex justify-between items-center border-b border-gray-200 pb-2"><span className="font-semibold text-gray-700">Remaining Balance (₹1.0/km)</span><span className="font-bold text-slate-900">₹{trip.driver_remaining || 0}</span></div>
                      <div className="flex justify-between items-center border-b border-gray-200 pb-2"><span className="font-semibold text-gray-700">Adv Round Off (Nearest ₹500)</span><span className="font-bold text-slate-900">₹{driverAdvRoundOff}</span></div>
                      <div className="flex justify-between items-center border-b border-gray-200 pb-2"><span className="font-semibold text-gray-700">Driver Advance Paid</span><span className="font-bold text-emerald-700">₹{syncedDriverAdvPaid}</span></div>
                      <div className="flex justify-between items-center border-b border-gray-200 pb-2 col-span-2"><span className="font-semibold text-gray-700">Driver Advance Pending</span><span className={`font-bold ${syncedDriverAdvPending > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>₹{syncedDriverAdvPending}</span></div>
                      <div className="flex justify-between items-center border-b border-gray-200 pb-2 col-span-2 bg-blue-100 p-2 rounded"><span className="font-extrabold text-gray-900">Total Driver Pay (₹4.5/km)</span><span className="font-extrabold text-slate-700">₹{trip.driver_total || 0}</span></div>
                  </div>

                  <div className="border border-gray-200 rounded-xl overflow-hidden bg-white">
                      <table className="w-full text-left text-xs">
                          <thead className="bg-slate-100 text-slate-700 uppercase font-bold border-b border-gray-200">
                              <tr>
                                  <th className="p-2.5">Date</th>
                                  <th className="p-2.5">Category</th>
                                  <th className="p-2.5">Details (Liters / Place / Note)</th>
                                  <th className="p-2.5 text-right">Amount</th>
                              </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                              {hisaabEntries.map((item, idx) => (
                                  <tr key={idx} className="hover:bg-gray-50 font-medium">
                                      <td className="p-2.5 text-gray-600">{formatDate(item.date)}</td>
                                      <td className="p-2.5 font-bold text-slate-800">{item.category}</td>
                                      <td className="p-2.5 text-gray-600">
                                          {item.category === 'Diesel' ? `${item.liters || 0} Ltrs at ${item.place || 'N/A'}` : (item.reason || item.place || '-')}
                                      </td>
                                      <td className="p-2.5 text-right font-bold text-rose-600">₹{item.amount || 0}</td>
                                  </tr>
                              ))}
                              {hisaabEntries.length === 0 && (
                                  <tr>
                                      <td colSpan="4" className="p-4 text-center text-gray-400 italic">No driver hisaab entries recorded yet.</td>
                                  </tr>
                              )}
                          </tbody>
                      </table>
                  </div>
              </div>

              {trip?.telemetry?.lat && (
                <div className="mt-8 border-2 border-slate-900 rounded-lg p-4 bg-white print:border-2 print:border-slate-900 print:break-inside-avoid">
                    <h3 className="font-bold text-base mb-3 text-slate-800 uppercase tracking-wide border-b border-slate-200 pb-2">Geospatial Tracking Record</h3>
                    <div className="flex flex-col sm:flex-row gap-4">
                        <div className="w-full sm:w-1/2 h-[200px] border border-gray-300 rounded overflow-hidden z-0 relative">
                            <MapContainer center={[trip.telemetry.lat, trip.telemetry.lng]} zoom={13} style={{ height: "100%", width: "100%", zIndex: 0 }} zoomControl={false} dragging={false} scrollWheelZoom={false}>
                               <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                               <Marker position={[trip.telemetry.lat, trip.telemetry.lng]} />
                            </MapContainer>
                        </div>
                        <div className="w-full sm:w-1/2 space-y-2 text-sm text-slate-700">
                            <div className="flex justify-between border-b pb-1"><strong>Status:</strong> <span className="font-bold text-emerald-600">{trip.telemetry.status}</span></div>
                            <div className="flex justify-between border-b pb-1"><strong>Speed:</strong> <span>{trip.telemetry.speed} km/h</span></div>
                            <div className="flex justify-between border-b pb-1"><strong>Fuel Level:</strong> <span className="font-bold">{trip.telemetry.fuel_level} L</span></div>
                            <div className="flex justify-between pb-1"><strong>Coordinates:</strong> <span>{trip.telemetry.lat.toFixed(4)}, {trip.telemetry.lng.toFixed(4)}</span></div>
                        </div>
                    </div>
                </div>
              )}

              <div className="hidden print:flex justify-between mt-20 pt-8">
                  <div className="border-t border-gray-400 w-48 text-center pt-2 font-semibold text-sm">Receiver's Signature</div>
                  <div className="border-t border-gray-400 w-48 text-center pt-2 font-semibold text-sm">Authorized Signatory</div>
              </div>
            </div>
          )}

          {/* 🌟 CLIENT BILL VIEW */}
          {viewType === 'bill' && (
              <div className="bill-print-container w-full max-w-[850px] text-black font-sans leading-snug mx-auto p-4 print:p-0 animate-in fade-in">
                  <div className="text-center mb-2">
                      <h1 className="text-3xl font-extrabold text-black tracking-widest leading-none mb-1">{currentComp.name}</h1>
                      <p className="text-[13px] font-bold whitespace-pre-line leading-tight">{currentComp.address}</p>
                      <div className="flex justify-center gap-6 mt-1 text-[12px] font-bold"><span>GST NO.: {currentComp.gst}</span><span>PAN No.: {currentComp.pan}</span></div>
                      <p className="text-[11px] font-bold mt-1">Email: {currentComp.email}, Mob. {currentComp.phone}</p>
                  </div>

                  <div className="border border-black flex justify-between">
                      <div className="w-[60%] border-r border-black p-2.5 text-[12px]">
                          <p className="font-bold">TO,</p>
                          
                          {/* 🌟 1. MANUAL OR DROPDOWN PARTY NAME */}
                          <div className="mt-1">
                              <input 
                                type="text" 
                                list="bill-parties-dropdown-trip"
                                value={billPartyName} 
                                onChange={(e) => setBillPartyName(e.target.value.toUpperCase())} 
                                placeholder="ENTER CLIENT / PARTY NAME" 
                                className="w-full font-bold uppercase outline-none bg-transparent border-b border-dashed border-gray-300 focus:border-blue-500 p-0 text-[12px] leading-tight print:hidden" 
                              />
                              <div className="hidden print:block font-bold uppercase text-[12px] leading-tight break-words">{billPartyName}</div>
                              <datalist id="bill-parties-dropdown-trip">
                                  {partyList.map((p, idx) => (
                                      <option key={idx} value={p}>{p}</option>
                                  ))}
                              </datalist>
                          </div>

                          {/* 🌟 2. MANUAL EDITABLE DESTINATION CITY & STATE LINE */}
                          <div className="mt-0.5">
                              <input 
                                type="text" 
                                value={billPartyCity} 
                                onChange={(e) => setBillPartyCity(e.target.value.toUpperCase())} 
                                placeholder="CITY, STATE (e.g. BAHRAICH, RAJ.)" 
                                className="w-full font-bold uppercase outline-none bg-transparent border-b border-dashed border-gray-300 focus:border-blue-500 p-0 text-[12px] leading-tight print:hidden" 
                              />
                              <div className="hidden print:block font-bold uppercase text-[12px] leading-tight break-words">{billPartyCity}</div>
                          </div>

                          {/* 🌟 3. MANUAL EDITABLE GST NUMBER */}
                          <div className="flex items-center gap-1 mt-2">
                              <span className="font-bold">GST:-</span>
                              <input 
                                type="text" 
                                value={billPartyGst} 
                                onChange={(e) => setBillPartyGst(e.target.value.toUpperCase())} 
                                placeholder="ENTER PARTY GST NUMBER" 
                                className="flex-1 font-bold uppercase outline-none bg-transparent border-b border-dashed border-gray-300 focus:border-blue-500 p-0 text-[12px] print:hidden" 
                              />
                              <span className="hidden print:inline font-bold uppercase text-[12px]">{billPartyGst}</span>
                          </div>

                          <p className="font-bold">STATE: RAJASTHAN / STATE CODE: 08</p>
                      </div>
                      
                      {/* 🌟 INCORPORATING OPTIONAL REPORTED & UNLOADING DATES IN THE BILL TOP RIGHT */}
                      <div className="w-[40%] text-[13px] font-bold">
                          <div className="border-b border-black p-2 flex justify-between">
                              <span>Invoice No.:</span>
                              <span>{localInvoiceNo || finance.bill_no}</span>
                          </div>
                          <div className="border-b border-black p-2 flex justify-between">
                              <span>Billing Date:</span>
                              <span>{formatDate(localBillDate || trip.trip_start_date)}</span>
                          </div>
                          <div className="border-b border-black p-2 flex justify-between text-[11px] text-gray-800">
                              <span>Reported Date:</span>
                              <span>{trip.reported_date ? formatDate(trip.reported_date) : '-'}</span>
                          </div>
                          <div className="p-2 flex justify-between text-[11px] text-gray-800">
                              <span>Unloading Date:</span>
                              <span>{trip.unloading_date ? formatDate(trip.unloading_date) : '-'}</span>
                          </div>
                      </div>
                  </div>
                  
                  <div className="border-x border-b border-black p-1 text-center text-[12px] font-bold">GST PAYABLE UNDER REVERSE CHARGES - YES/NO</div>

                  <table className="w-full table-fixed border-collapse border border-black text-[10px] font-bold text-center mt-[-1px]">
                      <thead>
                          <tr>
                              <th className="border border-black p-1 w-[11%] leading-tight">LOADING<br/>DATE</th>
                              <th className="border border-black p-1 w-[10%] leading-tight">LR.NO.</th>
                              <th className="border border-black p-1 w-[13%] leading-tight">VEHICLE<br/>NO.</th>
                              <th className="border border-black p-1 w-[12%] leading-tight">FROM</th>
                              <th className="border border-black p-1 w-[12%] leading-tight">TO</th>
                              <th className="border border-black p-1 w-[5%] leading-tight">WT</th>
                              <th className="border border-black p-1 w-[5%] leading-tight">RATE</th>
                              <th className="border border-black p-1 w-[10%] leading-tight">FREIGHT</th>
                              <th className="border border-black p-1 w-[7%] leading-tight">UNLOAD<br/>CHG</th>
                              <th className="border border-black p-1 w-[7%] leading-tight">RATE<br/>DIFF</th>
                              <th className="border border-black p-1 w-[8%] leading-tight">TOTAL<br/>FREIGHT</th>
                          </tr>
                      </thead>
                      <tbody>
                          <tr>
                              <td className="border-r border-black p-1 align-top pt-2 h-16 truncate text-[9.5px]">
                                  {formatDate(trip.trip_start_date) || '-'}
                              </td>
                              <td className="border-r border-black p-1 align-top pt-2 break-all text-[9.5px]">
                                  {trip.lr_no || '-'}
                              </td>
                              <td className="border-r border-black p-1 align-top pt-2 break-all text-[10px]">
                                  {trip.vehicle_number}
                              </td>
                              <td className="border-r border-black p-1 align-top pt-2 uppercase break-words text-[9.5px]">
                                  {trip.source_city}
                              </td>
                              <td className="border-r border-black p-1 align-top pt-2 uppercase break-words text-[9.5px]">
                                  {trip.destination_city}
                              </td>
                              <td className="border-r border-black p-1 align-top pt-2"></td>
                              <td className="border-r border-black p-1 align-top pt-2"></td>
                              <td className="border-r border-black p-1 align-top pt-2 text-right pr-1">
                                  {freight.toFixed(2)}
                              </td>
                              <td className="border-r border-black p-1 align-top pt-2 text-right pr-1">
                                  {loadingCharge > 0 ? loadingCharge.toFixed(2) : ''}
                              </td>
                              <td className="border-r border-black p-1 align-top pt-2 text-right pr-1">
                                  {holdingCharge > 0 ? holdingCharge.toFixed(2) : ''}
                              </td>
                              <td className="p-1 align-top pt-2 text-right pr-1">
                                  {exactBillTotalFreight.toFixed(2)}
                              </td>
                          </tr>
                          
                          <tr className="border-t border-black">
                              <td colSpan="8" rowSpan="7" className="border-r border-black p-2.5 align-bottom text-left uppercase text-[12px] leading-snug">
                                  TOTAL INVOICE AMOUNT (IN WORDS):<br/>
                                  <span className="font-extrabold text-[12.5px] mt-1 block">
                                      {numberToWords(finalTotalAmount)}
                                  </span>
                              </td>
                              <td colSpan="2" className="border-r border-black p-1 text-left pl-2">TOTAL</td>
                              <td className="p-1 text-right pr-2">{exactBillTotalFreight.toFixed(2)}</td>
                          </tr>
                          <tr>
                              <td colSpan="2" className="border-r border-t border-black p-1 text-left pl-2">ADD:SGST</td>
                              <td className="border-t border-black p-1 text-right pr-2">{(!isIGST && isGstEnabled && gstAmount > 0) ? gstHalf : ''}</td>
                          </tr>
                          <tr>
                              <td colSpan="2" className="border-r border-t border-black p-1 text-left pl-2">ADD:CGST</td>
                              <td className="border-t border-black p-1 text-right pr-2">{(!isIGST && isGstEnabled && gstAmount > 0) ? gstHalf : ''}</td>
                          </tr>
                          <tr>
                              <td colSpan="2" className="border-r border-t border-black p-1 text-left pl-2">ADD:IGST</td>
                              <td className="border-t border-black p-1 text-right pr-2">{(isIGST && isGstEnabled && gstAmount > 0) ? gstAmount.toFixed(2) : ''}</td>
                          </tr>
                          <tr>
                              <td colSpan="2" className="border-r border-t border-black p-1 text-left pl-2">TOTAL TAX AMOUNT</td>
                              <td className="border-t border-black p-1 text-right pr-2">{(isGstEnabled && gstAmount > 0) ? gstAmount.toFixed(2) : ''}</td>
                          </tr>
                          <tr>
                              <td colSpan="2" className="border-r border-t border-black p-1 text-left pl-2">TOTAL AMOUNT</td>
                              <td className="border-t border-black p-1 text-right pr-2">{finalTotalAmount.toFixed(2)}</td>
                          </tr>
                          <tr>
                              <td colSpan="2" className="border-r border-t border-black p-1 text-left pl-2">
                                  ADVANCE {tdsAmount > 0 ? `+ TDS (₹${tdsAmount})` : ''}
                              </td>
                              <td className="border-t border-black p-1 text-right pr-2">
                                  {(totalAdvances + tdsAmount + extraDeduction) > 0 ? (totalAdvances + tdsAmount + extraDeduction).toFixed(2) : ''}
                              </td>
                          </tr>
                          <tr className="border-t border-black">
                              <td colSpan="8" className="border-r border-black p-0 text-left align-top">
                                  <div className="bg-black text-white text-center py-0.5 text-[11px]">BANK DETAILS</div>
                                  <div className="flex text-[10px]">
                                      <div className="w-1/2 p-1.5 border-r border-black">
                                          A/C NO. <br/>510605010060611<br/>IFSC CODE: UBIN0551066<br/>BRANCH: SSI, JAIPUR<br/>UNION BANK OF INDIA
                                      </div>
                                      <div className="w-1/2 p-1.5">
                                          A/C NO. <br/>756001010050706<br/>IFSC CODE: UBIN0575607<br/>BRANCH: NEW SANGANER ROAD<br/>UNION BANK OF INDIA
                                      </div>
                                  </div>
                              </td>
                              <td colSpan="2" className="border-r border-black p-1 text-left pl-2 text-[12px]">BALANCE</td>
                              <td className="p-1 text-right pr-2 text-[12px] font-black">{balancePayment.toFixed(2)}</td>
                          </tr>
                      </tbody>
                  </table>

                  <div className="flex justify-end mt-12 pr-4 text-[12px] font-bold">
                      <div className="text-center"><p className="mb-8">For {currentComp.name}</p><p>Auth. Signatory</p></div>
                  </div>
              </div>
          )}

        </div>
      </div>

      {/* 🌟 SCROLLABLE ACTIVITY LOG SECTION */}
      <div className="print:hidden mt-8 mb-6">
        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden flex flex-col h-72">
           <div className="p-4 bg-gray-50 border-b border-gray-200 font-bold text-slate-800 text-sm flex items-center justify-between">
             <span>System Activity Logs</span>
             <span className="text-xs font-medium text-gray-500 bg-white px-2 py-1 rounded border border-gray-200 shadow-sm">Real-time</span>
           </div>
           <div className="flex-1 overflow-y-auto p-4 bg-slate-50/50">
               <ActivityLog />
           </div>
        </div>
      </div>

    </div>
  );
}

export default TripDetails;