import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { 
  Search, FileUp, PlusCircle, X, Printer, Save, Edit, Filter, 
  Trash2, CheckCircle2, Navigation, MapPin, Loader2, Calendar, Truck,
  Plus, CheckSquare
} from 'lucide-react';
import { useA4Print } from '../utils/printStyles';
import { MapContainer, TileLayer, Marker } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import ActivityLog from '../utils/ActivityLog';
import { checkBillNoDuplicate } from '../utils/billCheck';

delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png',
  iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
});

const API_BASE = import.meta.env.VITE_API_URL;
const PRESET_BANKS = ['JTA 0706', 'JTA 0611', 'JFC 7734', 'JFC 1487'];

const TRACKING_STATUSES = [
  "LOADING",
  "UNLOADING",
  "RUNNING",
  "EMPTY RUN",
  "UNDERMENT",
  "WAIT FOR LOAD",
  "VILLAGE",
  "OFFICE",
  "LOADED",
  "WOD",
  "HALTED"
];

function formatDate(dateStr) {
  if (!dateStr) return '-';
  const s = String(dateStr).slice(0, 10);
  const parts = s.split('-');
  return parts.length === 3 ? `${parts[2]}-${parts[1]}-${parts[0]}` : s;
}

const StatusTag = ({ status, deliveryDate }) => {
  if (deliveryDate) return <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-green-100 text-green-700 whitespace-nowrap">Completed</span>;
  if (status === 'Client Received') return <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-green-100 text-green-700 whitespace-nowrap">Client Received</span>;
  if (status === 'Received') return <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 whitespace-nowrap">POD at Office</span>;
  if (status === 'Forwarded') return <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-blue-100 text-blue-700 whitespace-nowrap">Forwarded</span>;
  return <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-100 text-amber-700 whitespace-nowrap">{status || 'Pending / In-Transit'}</span>;
};

function Trips() {
  const [activeTrips, setActiveTrips] = useState([]);
  const [allHistoricalTrips, setAllHistoricalTrips] = useState([]); 
  const [availableTrucks, setAvailableTrucks] = useState([]);
  const [parties, setParties] = useState([]);
  const [owners, setOwners] = useState([]);
  const [podFiles, setPodFiles] = useState({});
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState('newest'); 
  const [loading, setLoading] = useState(true);
  const [isLaunching, setIsLaunching] = useState(false); 

  // Form State
  const [tripData, setTripData] = useState({
    vehicle_number: '', source_city: '', destination_city: '', party_name: '', owner_name: '',
    gta_name: '', lr_no: '', eway_bill: '', eway_bill_expiry: '', trip_start_date: '', lw: '', freight_amount: '', total_km: '',
    reported_date: '', unloading_date: ''
  });
  
  // POD Quick Update State
  const [podUpdate, setPodUpdate] = useState({ 
    trip_id: '', pod_status: 'Pending', pod_arrived_office_date: '', pod_forwarded_client_date: '', pod_received_client_date: ''
  });

  // Modal States
  const [receiptModal, setReceiptModal] = useState({ isOpen: false, trip: null });
  const [editModal, setEditModal] = useState({ isOpen: false, tripData: null });
  
  const [completeModal, setCompleteModal] = useState({ 
    isOpen: false, trip: null, trip_unloaded: false, cleared_amount: '', cleared_date: '',
    reported_date: '',
    unloading_date: '',
    pod_status: 'Pending', pod_arrived_office_date: '', pod_forwarded_client_date: '', pod_received_client_date: ''
  });
  
  const [trackingModal, setTrackingModal] = useState({
    isOpen: false, trip_id: null, vehicle_number: '', tracking_location: '', tracking_status: 'RUNNING'
  });

  const [inlineLocations, setInlineLocations] = useState({});
  const [inlineStatuses, setInlineStatuses] = useState({});
  const [inlineYsdKms, setInlineYsdKms] = useState({});
  const [inlineReasons, setInlineReasons] = useState({});
  const [savingTrackingId, setSavingTrackingId] = useState(null);
  const [savedTrackingId, setSavedTrackingId] = useState(null);

  // Driver Hisaab State for Modal
  const [hisaabEntries, setHisaabEntries] = useState([]);
  const [hAmount, setHAmount] = useState('');
  const [hDate, setHDate] = useState(new Date().toISOString().split('T')[0]);
  const [hCategory, setHCategory] = useState('Diesel');
  const [hLiters, setHLiters] = useState('');
  const [hPlace, setHPlace] = useState('');
  const [hReason, setHReason] = useState('');

  // Finance State inside Modal
  const [activeCharges, setActiveCharges] = useState({ loading: false, holding: false, gst: false, bill_no: false });
  const [billNoError, setBillNoError] = useState('');
  const [finance, setFinance] = useState({ 
    freight_amount: 0, tds: 0, finance_remarks: '', loading_charge: 0, gst: 0, holding_charge: 0, extra_deduction: 0,
    total_km: 0, driver_advance: 0, driver_remaining: 0, driver_total: 0, diesel_liters_needed: 0, fastag_estimate: 0,
    advance_details: [{ date: '', amount: '' }], fastag_details: [], bill_no: '', bank_account: 'JFC 7734', 
    gst_enabled: false, include_loading_in_gst: false, include_holding_in_gst: false
  });
  
  const receiptRef = useRef(null);
  const handlePrint = useA4Print({ contentRef: receiptRef });

  useEffect(() => { 
    fetchAllData();
  }, []);

  useEffect(() => {
    const tId = receiptModal.trip?.trip_id;
    if (!receiptModal.isOpen || !tId || !activeCharges.bill_no) {
      setBillNoError('');
      return;
    }
    const timer = setTimeout(async () => {
      const check = await checkBillNoDuplicate(API_BASE, finance.bill_no, tId);
      setBillNoError(check.exists ? check.message : '');
    }, 300);
    return () => clearTimeout(timer);
  }, [finance.bill_no, activeCharges.bill_no, receiptModal.isOpen, receiptModal.trip?.trip_id]);

  const fetchAllData = async () => {
    setLoading(true);
    await Promise.all([
      fetchTrips(),
      fetchAvailableTrucks(),
      fetchParties(),
      fetchOwners(),
      fetchAllHistoryForMemory()
    ]);
    setLoading(false);
  };

  const fetchTrips = async () => { 
    try { 
      const res = await axios.get(`${API_BASE}/trips/active`); 
      setActiveTrips(Array.isArray(res.data) ? res.data : []); 
    } catch (err) { 
      setActiveTrips([]); 
    } 
  };

  const fetchAllHistoryForMemory = async () => { 
    try { 
      const res = await axios.get(`${API_BASE}/trips/all`); 
      setAllHistoricalTrips(Array.isArray(res.data) ? res.data : []); 
    } catch (err) {} 
  };

  const fetchAvailableTrucks = async () => { 
    try { 
      const res = await axios.get(`${API_BASE}/assets`); 
      setAvailableTrucks(Array.isArray(res.data) ? res.data.filter(t => t.current_status !== 'In-Transit' && t.current_status !== 'Archived') : []); 
    } catch (err) {} 
  };

  const fetchParties = async () => { 
    try { 
      const res = await axios.get(`${API_BASE}/parties`); 
      setParties(Array.isArray(res.data) ? res.data.filter(Boolean) : []); 
    } catch (err) {} 
  };

  const fetchOwners = async () => { 
    try { 
      const res = await axios.get(`${API_BASE}/owners`); 
      setOwners(Array.isArray(res.data) ? res.data.filter(Boolean) : []); 
    } catch (err) {} 
  };

  useEffect(() => {
    if (tripData.source_city && tripData.destination_city) {
      const pastTrip = allHistoricalTrips.find(t => 
        t.source_city?.trim().toLowerCase() === tripData.source_city.trim().toLowerCase() && 
        t.destination_city?.trim().toLowerCase() === tripData.destination_city.trim().toLowerCase() && 
        parseFloat(t.total_km || 0) > 0
      );
      if (pastTrip && (!tripData.total_km || tripData.total_km === '')) {
        setTripData(prev => ({ ...prev, total_km: pastTrip.total_km }));
      }
    }
  }, [tripData.source_city, tripData.destination_city, allHistoricalTrips]);

  const uniqueSources = [...new Set([...activeTrips, ...allHistoricalTrips].map(t => t.source_city).filter(Boolean))];
  const uniqueDestinations = [...new Set([...activeTrips, ...allHistoricalTrips].map(t => t.destination_city).filter(Boolean))];
  const uniqueGtas = [...new Set([...activeTrips, ...allHistoricalTrips].map(t => t.gta_name).filter(Boolean))];

  const handleAddTrip = async () => {
    if (!tripData.vehicle_number.trim() || !tripData.source_city.trim() || !tripData.destination_city.trim()) {
      return alert("Please fill mandatory fields (Vehicle, Source, Destination)!");
    }
    setIsLaunching(true); 
    try { 
      await axios.post(`${API_BASE}/trips`, { 
        ...tripData, 
        trip_start_date: tripData.trip_start_date || new Date().toISOString().slice(0, 10), 
        eway_bill: tripData.eway_bill || '',
        eway_bill_expiry: tripData.eway_bill_expiry || null,
        reported_date: tripData.reported_date || null,
        unloading_date: tripData.unloading_date || null,
        freight_amount: parseFloat(tripData.freight_amount) || 0, 
        total_km: parseFloat(tripData.total_km) || 0 
      });
      alert("Trip Launched Successfully! 🚀");
      setTripData({ vehicle_number: '', source_city: '', destination_city: '', party_name: '', owner_name: '', gta_name: '', lr_no: '', eway_bill: '', eway_bill_expiry: '', trip_start_date: '', lw: '', freight_amount: '', total_km: '', reported_date: '', unloading_date: ''});
      fetchAllData();
    } catch (err) { 
      alert(err.response?.data?.detail || "Failed to launch trip."); 
    } finally { 
      setIsLaunching(false); 
    }
  };

  const handleUpdateTrip = async () => {
    try { 
      await axios.put(`${API_BASE}/trips/${editModal.tripData.trip_id}`, {
        ...editModal.tripData,
        eway_bill: editModal.tripData.eway_bill ?? '',
        eway_bill_expiry: editModal.tripData.eway_bill_expiry || null,
      }); 
      alert("Trip Updated!"); 
      setEditModal({ isOpen: false, tripData: null }); 
      fetchTrips(); 
      fetchAllHistoryForMemory(); 
    } catch (err) { 
      alert("Failed to update trip details.");
    }
  };

  const handleUpdatePOD = async () => {
    if (!podUpdate.trip_id) return alert("Select trip first!");
    try { 
      await axios.put(`${API_BASE}/finances/${podUpdate.trip_id}/pod`, podUpdate); 
      alert("POD Updated!"); 
      fetchTrips(); 
    } catch (err) { 
      alert("Failed to update POD.");
    }
  };

  const handleOpenCompleteModal = (trip) => {
    setCompleteModal({ 
      isOpen: true, 
      trip: trip, 
      trip_unloaded: trip.trip_unloaded || false, 
      cleared_amount: '', 
      cleared_date: new Date().toISOString().split('T')[0], 
      reported_date: trip.reported_date || '', 
      unloading_date: trip.unloading_date || '',
      pod_status: trip.pod_status || 'Pending', 
      pod_arrived_office_date: trip.pod_arrived_office_date || '', 
      pod_forwarded_client_date: trip.pod_forwarded_client_date || '', 
      pod_received_client_date: trip.pod_received_client_date || '' 
    });
  };

  const handleConfirmCompleteTrip = async () => {
    const trip = completeModal.trip;
    try { 
      let podPath = null;
      if (podFiles[trip.trip_id]) { 
        const formData = new FormData(); 
        formData.append("file", podFiles[trip.trip_id]); 
        podPath = (await axios.post(`${API_BASE}/upload-pod`, formData)).data.path; 
      }
      await axios.put(`${API_BASE}/trips/${trip.trip_id}/complete`, { 
        actual_delivery_date: new Date().toISOString().split('T')[0], 
        reported_date: completeModal.reported_date || null,
        unloading_date: completeModal.unloading_date || null,
        pod_image_path: podPath, 
        trip_unloaded: completeModal.trip_unloaded, 
        amount_cleared: false, 
        cleared_amount: parseFloat(completeModal.cleared_amount) || 0, 
        cleared_date: completeModal.cleared_date || null, 
        pod_status: completeModal.pod_status, 
        pod_arrived_office_date: completeModal.pod_arrived_office_date || null, 
        pod_forwarded_client_date: completeModal.pod_forwarded_client_date || null, 
        pod_received_client_date: completeModal.pod_received_client_date || null 
      });
      alert("Completed Successfully!"); 
      setCompleteModal({ isOpen: false, trip: null, trip_unloaded: false, cleared_amount: '', cleared_date: '', reported_date: '', unloading_date: '', pod_status: 'Pending', pod_arrived_office_date: '', pod_forwarded_client_date: '', pod_received_client_date: '' }); 
      fetchAllData();
    } catch (err) { 
      alert("Failed to complete trip.");
    }
  };

  const handleForceDelete = async (trip_id, tracking_number) => {
    if (window.confirm(`🚨 DANGER: Force delete trip ${tracking_number}?`)) {
      try { 
        await axios.delete(`${API_BASE}/trips/${trip_id}`); 
        alert("Deleted."); 
        fetchAllData(); 
      } catch (err) { 
        alert("Delete failed.");
      }
    }
  };

  const openTrackingModal = (trip) => {
    setTrackingModal({
      isOpen: true,
      trip_id: trip.trip_id,
      vehicle_number: trip.vehicle_number,
      tracking_location: trip.tracking_location || trip.source_city || '',
      tracking_status: trip.tracking_status || 'RUNNING'
    });
  };

  const saveTrackingUpdate = async () => {
    try {
      await axios.put(`${API_BASE}/trips/${trackingModal.trip_id}/tracking`, {
        tracking_location: trackingModal.tracking_location.toUpperCase(),
        tracking_status: trackingModal.tracking_status
      });
      alert("Morning Tracking Updated Successfully! 📍");
      setTrackingModal({ isOpen: false, trip_id: null, vehicle_number: '', tracking_location: '', tracking_status: 'RUNNING' });
      fetchTrips();
    } catch (err) {
      alert("Failed to update tracking.");
    }
  };

  const saveInlineTracking = async (trip, overrideLoc, overrideStatus, overrideYsd, overrideReason) => {
    if (savingTrackingId === trip.trip_id) return;
    const nextLoc = String(overrideLoc !== undefined ? overrideLoc : (inlineLocations[trip.trip_id] ?? trip.tracking_location ?? trip.source_city ?? '')).toUpperCase().trim();
    const nextStatus = String(overrideStatus !== undefined ? overrideStatus : (inlineStatuses[trip.trip_id] ?? trip.tracking_status ?? 'RUNNING'));
    const nextYsd = String(overrideYsd !== undefined ? overrideYsd : (inlineYsdKms[trip.trip_id] ?? trip.yesterday_km ?? '')).trim();
    const nextReason = String(overrideReason !== undefined ? overrideReason : (inlineReasons[trip.trip_id] ?? trip.tracking_reason ?? '')).toUpperCase().trim();
    setSavingTrackingId(trip.trip_id);
    try {
      await axios.put(`${API_BASE}/trips/${trip.trip_id}/tracking`, {
        tracking_location: nextLoc,
        tracking_status: nextStatus,
        yesterday_km: nextYsd,
        tracking_reason: nextReason
      });
      setActiveTrips(prev => prev.map(t => t.trip_id === trip.trip_id ? {
        ...t,
        tracking_location: nextLoc,
        tracking_status: nextStatus,
        yesterday_km: nextYsd,
        tracking_reason: nextReason,
        location_source: 'MANUAL',
        ysd_source: 'MANUAL'
      } : t));
      setSavedTrackingId(trip.trip_id);
      setTimeout(() => {
        setSavedTrackingId(curr => (curr === trip.trip_id ? null : curr));
      }, 2000);
    } catch (err) {
      console.error("Failed to save morning location:", err);
      const errDetail = err?.response?.data?.detail || err?.message || "Unknown error";
      alert(`Failed to save morning location: ${errDetail}`);
    } finally {
      setSavingTrackingId(null);
    }
  };

  const openReceiptModal = async (trip) => {
    try {
      const res = await axios.get(`${API_BASE}/track/${encodeURIComponent(trip.tracking_number)}`);
      const tripData = res.data.trip || res.data;
      
      const parsedAdvances = tripData.advance_details 
          ? (typeof tripData.advance_details === 'string' ? JSON.parse(tripData.advance_details) : tripData.advance_details) : [];
      const parsedFastag = tripData.fastag_details 
          ? (typeof tripData.fastag_details === 'string' ? JSON.parse(tripData.fastag_details) : tripData.fastag_details) : [];

      const gstActive = Boolean(tripData.gst_enabled);
      const incLoadingGst = Boolean(tripData.include_loading_in_gst);
      const incHoldingGst = Boolean(tripData.include_holding_in_gst);

      const currentOwner = tripData.owner_name?.toUpperCase() || '';
      const defaultBank = ['JTA', 'JTA(A)'].includes(currentOwner) ? 'JTA 0706' : 'JFC 7734';

      const km = parseFloat(tripData.total_km) || 0;
      const mileage = parseFloat(tripData.mileage) || 5.5;
      const defaultDiesel = km > 0 ? (km / mileage).toFixed(2) : 0;
      const defaultFastag = km > 0 ? (km * 5.75) : 0;

      setFinance({
        freight_amount: tripData.freight_amount || 0, loading_charge: tripData.loading_charge || 0, gst: tripData.gst || 0, holding_charge: tripData.holding_charge || 0,
        tds: tripData.tds || 0, extra_deduction: tripData.extra_deduction || 0, finance_remarks: tripData.finance_remarks || '',
        total_km: km, driver_advance: tripData.driver_advance || 0, driver_remaining: tripData.driver_remaining || 0, driver_total: tripData.driver_total || 0,
        diesel_liters_needed: parseFloat(tripData.diesel_liters_needed) || defaultDiesel, fastag_estimate: parseFloat(tripData.fastag_estimate) || defaultFastag,
        advance_details: parsedAdvances.length > 0 ? parsedAdvances : [{ date: '', amount: '' }], fastag_details: parsedFastag,
        bill_no: tripData.bill_no || '', bank_account: tripData.bank_account || defaultBank, gst_enabled: gstActive, include_loading_in_gst: incLoadingGst, include_holding_in_gst: incHoldingGst
      });
      setActiveCharges({ loading: parseFloat(tripData.loading_charge || 0) > 0, holding: parseFloat(tripData.holding_charge || 0) > 0, gst: Boolean(tripData.gst_enabled), bill_no: !!tripData.bill_no });
      
      setReceiptModal({ isOpen: true, trip: tripData });

      try {
        const hisaabRes = await axios.get(`${API_BASE}/trips/${tripData.trip_id}/driver-hisaab`);
        setHisaabEntries(Array.isArray(hisaabRes.data) ? hisaabRes.data : []);
      } catch (err) {
        setHisaabEntries([]);
      }
    } catch (err) { 
      alert("Error loading receipt details."); 
    }
  };

  const handleFinanceChange = (field, value, customActiveCharges = activeCharges, customFinance = finance) => {
    let newFinance = { ...customFinance };
    if (field !== 'TOGGLE_ACTIVE') newFinance[field] = value;
    if (['freight_amount', 'loading_charge', 'holding_charge', 'gst_enabled', 'include_loading_in_gst', 'include_holding_in_gst', 'TOGGLE_ACTIVE'].includes(field)) {
        const freight = parseFloat(newFinance.freight_amount || 0); 
        const loading = customActiveCharges.loading ? parseFloat(newFinance.loading_charge || 0) : 0; 
        const holding = customActiveCharges.holding ? parseFloat(newFinance.holding_charge || 0) : 0;
        newFinance.gst = newFinance.gst_enabled ? ((freight + (newFinance.include_loading_in_gst ? loading : 0) + (newFinance.include_holding_in_gst ? holding : 0)) * 0.18).toFixed(2) : 0.00;
    }
    setFinance(newFinance);
  };

  const toggleCharge = (chargeName) => {
    const newActive = { ...activeCharges, [chargeName]: !activeCharges[chargeName] };
    setActiveCharges(newActive); 
    handleFinanceChange('TOGGLE_ACTIVE', null, newActive, finance);
  };

  const handleArrayChange = (arrayName, index, field, value) => {
    const newArr = [...finance[arrayName]];
    newArr[index] = { ...newArr[index], [field]: value };
    setFinance({ ...finance, [arrayName]: newArr });
  };
  const addArrayRow = (arrayName, emptyObj) => setFinance({ ...finance, [arrayName]: [...finance[arrayName], emptyObj] });
  const removeArrayRow = (arrayName, index) => setFinance({ ...finance, [arrayName]: finance[arrayName].filter((_, i) => i !== index) });

  // 🌟 MANUAL FASTAG HANDLER
  const handleManualFastagChange = (val) => {
    let newArr = [...finance.fastag_details];
    const existingIdx = newArr.findIndex(f => f.place === 'MANUAL_LUMPSUM');
    if (existingIdx >= 0) {
        if (val === '' || val === '0') newArr.splice(existingIdx, 1);
        else newArr[existingIdx].amount = val;
    } else if (val !== '' && val !== '0') {
        newArr.push({ date: formatDate(new Date().toISOString()), place: 'MANUAL_LUMPSUM', amount: val });
    }
    setFinance({...finance, fastag_details: newArr});
  };

  const handleKmChange = (e) => {
    const km = parseFloat(e.target.value) || 0;
    const mileage = parseFloat(receiptModal.trip?.mileage) || 5.5; 
    setFinance({ ...finance, total_km: km, driver_advance: km * 3.5, driver_remaining: km * 1.0, driver_total: km * 4.5, fastag_estimate: km * 5.75, diesel_liters_needed: km > 0 ? (km / mileage).toFixed(2) : 0 });
  };

  const handleSaveFinance = async () => {
    if (billNoError) {
      alert(billNoError);
      return;
    }
    try {
      await axios.post(`${API_BASE}/finances/calculate`, { 
        ...finance, 
        loading_charge: activeCharges.loading ? finance.loading_charge : 0, 
        holding_charge: activeCharges.holding ? finance.holding_charge : 0, 
        gst: finance.gst_enabled ? finance.gst : 0, 
        bill_no: activeCharges.bill_no ? finance.bill_no : '', 
        trip_id: receiptModal.trip.trip_id 
      });
      alert("Ledger Saved!"); 
      fetchTrips(); 
    } catch (err) { 
      alert(err.response?.data?.detail || "Error saving finance.");
    }
  };

  const handleAddHisaab = async (e) => {
    e.preventDefault();
    if (!receiptModal.trip?.trip_id) return;
    try {
      const payload = {
        amount: parseFloat(hAmount || 0), date: hDate, category: hCategory,
        liters: hCategory === 'Diesel' ? parseFloat(hLiters || 0) : 0, place: hPlace, reason: hReason
      };
      const res = await axios.post(`${API_BASE}/trips/${receiptModal.trip.trip_id}/driver-hisaab`, payload);
      setHisaabEntries(res.data.entries || []);
      setHAmount(''); setHLiters(''); setHPlace(''); setHReason('');
      fetchTrips();
    } catch (err) { alert("Failed to save driver hisaab entry."); }
  };

  const handleDeleteHisaab = async (index) => {
    if (!window.confirm("Remove this entry?")) return;
    try {
      const res = await axios.delete(`${API_BASE}/trips/${receiptModal.trip.trip_id}/driver-hisaab/${index}`);
      setHisaabEntries(res.data.entries || []);
      fetchTrips();
    } catch (err) { alert("Failed to delete entry."); }
  };

  let processedTrips = activeTrips.filter(t => 
    (t.tracking_number || '').toLowerCase().includes(searchTerm.toLowerCase()) || 
    (t.vehicle_number || '').toLowerCase().includes(searchTerm.toLowerCase()) || 
    (t.party_name || '').toLowerCase().includes(searchTerm.toLowerCase()) || 
    (t.owner_name || '').toLowerCase().includes(searchTerm.toLowerCase())
  );
  
  if (sortBy === 'newest') processedTrips.sort((a, b) => new Date(b.trip_start_date) - new Date(a.trip_start_date));
  else if (sortBy === 'oldest') processedTrips.sort((a, b) => new Date(a.trip_start_date) - new Date(b.trip_start_date));
  else if (sortBy === 'advance-pending') processedTrips = processedTrips.filter(t => parseFloat(t.freight_amount) > 0 && parseFloat(t.adv_amt || 0) === 0);

  const isCustomBank = finance.bank_account === '' || !PRESET_BANKS.includes(finance.bank_account);
  
  // Fastag splitting
  const manualFastagEntry = (finance.fastag_details || []).find(f => f.place === 'MANUAL_LUMPSUM') || { amount: '' };
  const excelFastagLogs = (finance.fastag_details || []).filter(f => f.place !== 'MANUAL_LUMPSUM');
  const totalFastagActual = (finance.fastag_details || []).reduce((s, f) => s + parseFloat(f.amount || 0), 0);

  // 🌟 FIX FOR CRASH: Correct Balance Calculations mapping explicitly
  const freight = parseFloat(finance.freight_amount || 0);
  const unloading = activeCharges.loading ? parseFloat(finance.loading_charge || 0) : 0; 
  const holdingCharge = activeCharges.holding ? parseFloat(finance.holding_charge || 0) : 0; 
  const exactBillTotalFreight = freight + unloading + holdingCharge; 
  const gstAmount = parseFloat(finance.gst || 0);
  const finalTotalAmount = exactBillTotalFreight + gstAmount;
  const totalAdvances = finance.advance_details.reduce((sum, adv) => sum + parseFloat(adv.amount || 0), 0);
  const tdsAmount = parseFloat(finance.tds || 0);
  const extraDeduction = parseFloat(finance.extra_deduction || 0);
  const rawBalance = finalTotalAmount - (totalAdvances + tdsAmount + extraDeduction);
  const balancePayment = (receiptModal.trip?.amount_cleared || rawBalance <= 0) ? 0.00 : rawBalance;
  
  const currentOwner = receiptModal.trip?.owner_name?.toUpperCase() || '';
  const isJFC = currentOwner === 'JFC'; 
  const activeCompanyCode = isJFC ? 'JFC' : 'JTA';
  const companyDetails = {
      JTA: { name: "JAIPUR TRANSPORT AGENCY", address: "K-13 GRAM ASARPUR, GOPALPURA BY PASS\nNARAYAN VIHAR, JAIPUR-302026", gst: "08AEOPJ8154L2ZT", pan: "AEOPJ8154L", email: "rohit_jain_2006@yahoo.com", phone: "9351925015, 9314111968" },
      JFC: { name: "JAIN FREIGHT CARRIER", address: "K-13 GRAM ASARPUR, GOPALPURA BY PASS\nNARAYAN VIHAR, JAIPUR-302026", gst: "08AEOPJ8154L2ZT", pan: "AEOPJ8154L", email: "rohit_jain_2006@yahoo.com", phone: "9351925015, 9314111968" }
  };
  const currentComp = companyDetails[activeCompanyCode];

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      
      {/* SECTION 1: LAUNCH NEW TRIP */}
      <section className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200">
        <h2 className="text-xl font-bold mb-4 flex items-center gap-2"><PlusCircle className="text-blue-600"/> Launch New Trip</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          <input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100 uppercase" list="available-trucks" placeholder="Search truck number *" value={tripData.vehicle_number} onChange={e => setTripData({...tripData, vehicle_number: e.target.value})} />
          <datalist id="available-trucks">{availableTrucks.map((t, i) => <option key={`trk-${i}`} value={t.vehicle_number} />)}</datalist>
          
          <input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100 uppercase" list="source-cities" placeholder="Source *" value={tripData.source_city} onChange={e => setTripData({...tripData, source_city: e.target.value})} />
          <datalist id="source-cities">{uniqueSources.map((c, i) => <option key={`src-${i}`} value={c} />)}</datalist>
          
          <input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100 uppercase" list="dest-cities" placeholder="Destination *" value={tripData.destination_city} onChange={e => setTripData({...tripData, destination_city: e.target.value})} />
          <datalist id="dest-cities">{uniqueDestinations.map((c, i) => <option key={`dst-${i}`} value={c} />)}</datalist>
          
          <input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100 uppercase" list="party-names" placeholder="Party name (Optional)" value={tripData.party_name} onChange={e => setTripData({...tripData, party_name: e.target.value})} />
          <datalist id="party-names">{parties.map((p, i) => <option key={`pty-${i}`} value={p} />)}</datalist>
          
          <input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100 uppercase" list="owner-names" placeholder="Owner Name (Optional)" value={tripData.owner_name} onChange={e => setTripData({...tripData, owner_name: e.target.value})} />
          <datalist id="owner-names">{owners.map((o, i) => <option key={`own-${i}`} value={o} />)}</datalist>
          
          <input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100 uppercase" list="gta-names" placeholder="GTA Name (Optional)" value={tripData.gta_name} onChange={e => setTripData({...tripData, gta_name: e.target.value})} />
          <datalist id="gta-names">{uniqueGtas.map((g, i) => <option key={`gta-${i}`} value={g} />)}</datalist>
          
          <input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100 uppercase" placeholder="LR No (Optional)" value={tripData.lr_no} onChange={e => setTripData({...tripData, lr_no: e.target.value})} />
          <input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100" type="number" placeholder="Estimated Route KM" value={tripData.total_km} onChange={e => setTripData({...tripData, total_km: e.target.value})} />
          <input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100" type="number" placeholder="Rough Freight (₹)" value={tripData.freight_amount} onChange={e => setTripData({...tripData, freight_amount: e.target.value})} />
          <input className="w-full border p-2.5 rounded-lg text-sm text-gray-500 outline-none focus:ring-2 focus:ring-blue-100" type="date" title="Launch Date" value={tripData.trip_start_date} onChange={e => setTripData({...tripData, trip_start_date: e.target.value})} />
          <input className="w-full border p-2.5 rounded-lg text-sm text-gray-500 outline-none focus:ring-2 focus:ring-blue-100" type="date" title="E-Way Bill Expiry Date" value={tripData.eway_bill_expiry} onChange={e => setTripData({...tripData, eway_bill_expiry: e.target.value})} />
          
          <input className="w-full border p-2.5 rounded-lg text-sm text-gray-500 outline-none focus:ring-2 focus:ring-blue-100" type="date" title="Reported at Destination / Waiting Date" value={tripData.reported_date} onChange={e => setTripData({...tripData, reported_date: e.target.value})} />
          <input className="w-full border p-2.5 rounded-lg text-sm text-gray-500 outline-none focus:ring-2 focus:ring-blue-100" type="date" title="Unloading Date" value={tripData.unloading_date} onChange={e => setTripData({...tripData, unloading_date: e.target.value})} />
          
          <div className="sm:col-span-2 xl:col-span-2"><input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100 uppercase" placeholder="L/W Details (Optional)" value={tripData.lw} onChange={e => setTripData({...tripData, lw: e.target.value})} /></div>
          
          <button 
            onClick={handleAddTrip} 
            disabled={isLaunching}
            className={`w-full sm:col-span-2 lg:col-span-1 xl:col-span-1 text-white p-2.5 rounded-lg font-bold shadow-sm transition ${isLaunching ? 'bg-slate-400 cursor-not-allowed' : 'bg-slate-900 hover:bg-slate-800 cursor-pointer'}`}
          >
            {isLaunching ? (
              <span className="flex items-center justify-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Launching...</span>
            ) : (
              'Launch Route 🚀'
            )}
          </button>
        </div>
      </section>

      {/* SECTION 2: POD TRACKING & QUICK UPDATE */}
      <section className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 mt-4">
        <h2 className="text-xl font-bold mb-4 flex items-center gap-2"><FileUp className="text-blue-600"/> POD Tracking & Management</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4 items-end">
          <div className="sm:col-span-2 lg:col-span-2">
            <input className="w-full border p-2.5 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-100" list="pod-trip-numbers" placeholder="Search trip ID for POD update..." value={podUpdate.trip_id} onChange={(e) => setPodUpdate({...podUpdate, trip_id: e.target.value})} />
            <datalist id="pod-trip-numbers">{activeTrips.map((t, i) => <option key={`pod-${i}`} value={t.trip_id} label={t.tracking_number || t.trip_id} />)}</datalist>
          </div>
          <div>
            <select className="w-full border border-gray-300 rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-blue-100 outline-none bg-white cursor-pointer" value={podUpdate.pod_status} onChange={(e) => setPodUpdate({...podUpdate, pod_status: e.target.value})}>
              <option value="Pending">Pending</option>
              <option value="Received">Received at Office</option>
              <option value="Forwarded">Forwarded to Party</option>
              <option value="Client Received">Received by Party</option>
            </select>
          </div>
          <div>
            <input type="date" className="w-full border p-2.5 rounded-lg text-sm text-gray-500 outline-none focus:ring-2 focus:ring-blue-100" title="Office Arrival Date" value={podUpdate.pod_arrived_office_date} onChange={(e) => setPodUpdate({...podUpdate, pod_arrived_office_date: e.target.value})} />
          </div>
          <div>
            <input type="date" className="w-full border p-2.5 rounded-lg text-sm text-gray-500 outline-none focus:ring-2 focus:ring-blue-100" title="Forwarded to Client Date" value={podUpdate.pod_forwarded_client_date} onChange={(e) => setPodUpdate({...podUpdate, pod_forwarded_client_date: e.target.value})} />
          </div>
          <div className="sm:col-span-1 lg:col-span-1">
            <button onClick={handleUpdatePOD} className="w-full bg-slate-900 text-white p-2.5 rounded-lg font-bold hover:bg-slate-800 transition shadow-sm cursor-pointer whitespace-nowrap">Update POD</button>
          </div>
        </div>
      </section>

      {/* SECTION 3: ACTIVE TRIPS TABLE */}
      <section className="space-y-4">
        <div className="flex flex-col md:flex-row gap-4 items-start md:items-center justify-between bg-white p-4 rounded-2xl border border-gray-200 shadow-sm">
           <div className="flex items-center gap-3">
             <h2 className="text-xl font-bold text-slate-800">Active Trips Fleet</h2>
             <span className="bg-blue-100 text-blue-800 text-xs font-black px-2.5 py-1 rounded-full">{activeTrips.length} Active</span>
           </div>
           <div className="flex flex-col sm:flex-row items-center gap-3 w-full md:w-auto">
             <div className="relative w-full sm:w-auto">
               <Filter className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
               <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} className="w-full sm:w-auto border border-gray-200 rounded-lg p-2.5 pl-9 pr-8 text-sm focus:ring-2 focus:ring-slate-100 outline-none text-slate-700 font-medium cursor-pointer bg-white">
                 <option value="newest">Latest Launch Date</option>
                 <option value="oldest">Oldest Launch Date</option>
                 <option value="advance-pending">Advance Pending ⚠️</option>
               </select>
             </div>
             <div className="relative w-full sm:w-72">
               <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
               <input type="text" placeholder="Search tracking, truck, or party..." value={searchTerm} onChange={e => setSearchTerm(e.target.value)} className="w-full border border-gray-200 rounded-lg p-2.5 pl-9 text-sm focus:ring-2 focus:ring-slate-100 outline-none" />
             </div>
           </div>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-x-auto relative">
          {loading ? (
            <div className="p-12 flex flex-col items-center justify-center text-gray-400">
               <Loader2 className="h-8 w-8 animate-spin mb-2" />
               <p className="font-semibold text-sm">Loading Fleet...</p>
            </div>
          ) : (
            <table className="w-full text-sm text-left whitespace-nowrap min-w-[1200px]">
              <thead className="bg-gray-50 border-b text-gray-600 font-semibold uppercase text-xs tracking-wider">
                <tr>
                  <th className="p-4 w-1/5">Trip / Tracking No.</th>
                  <th className="p-4 w-1/6">Vehicle & Party</th>
                  <th className="p-4 w-1/6">Route</th>
                  <th className="p-4 w-1/5">GPS / Morning Location</th>
                  <th className="p-4 w-1/6">POD Status & File</th>
                  <th className="p-4 w-1/6 text-center">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {processedTrips.map((trip, index) => (
                  <tr key={trip.trip_id || `active-trip-${index}`} className="hover:bg-blue-50/20 transition">
                    
                    <td className="p-4">
                      <a href={`/trip-details/${trip.trip_id}`} className="text-blue-600 font-bold hover:underline transition block">
                        {trip.tracking_number}
                      </a>
                      <div className="text-xs text-gray-500 mt-1 flex items-center gap-1">
                        <Calendar className="h-3 w-3"/> Launched: {trip.trip_start_date || '-'}
                      </div>
                      {trip.reported_date && (
                        <div className="text-[10px] text-amber-700 font-semibold mt-0.5">
                          Waiting since: {trip.reported_date}
                        </div>
                      )}
                      {trip.unloading_date && (
                        <div className="text-[10px] text-emerald-700 font-semibold mt-0.5">
                          Unloaded: {trip.unloading_date}
                        </div>
                      )}
                    </td>

                    <td className="p-4">
                      <div className="font-bold text-slate-900 text-base">{trip.vehicle_number}</div>
                      <div className="text-xs font-semibold text-gray-600 bg-gray-100 px-2 py-0.5 rounded inline-block mt-1">
                        {trip.party_name || 'No Party'} {trip.owner_name ? `(${trip.owner_name})` : ''}
                      </div>
                    </td>

                    <td className="p-4">
                      <div className="font-bold text-gray-800">{trip.source_city}</div>
                      <div className="text-xs text-gray-400 my-0.5">↓ to ↓</div>
                      <div className="font-bold text-gray-800">{trip.destination_city}</div>
                    </td>

                    <td className="p-4">
                      <div className="bg-amber-50 border border-amber-200 p-3 rounded-xl flex flex-col gap-2 w-[290px]">
                          <div className="flex items-center justify-between gap-2 min-w-0">
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className="text-[10px] font-bold text-amber-800 uppercase tracking-wider">M_Location</span>
                                {trip.location_source === 'GPS' ? (
                                  <span className="text-[9px] font-extrabold bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded uppercase">Live GPS</span>
                                ) : (
                                  <span className="text-[9px] font-extrabold bg-amber-200/70 text-amber-900 px-1.5 py-0.5 rounded uppercase">Manual</span>
                                )}
                              </div>
                              <select
                                value={inlineStatuses[trip.trip_id] ?? trip.tracking_status ?? 'RUNNING'}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setInlineStatuses(prev => ({ ...prev, [trip.trip_id]: val }));
                                  saveInlineTracking(trip, undefined, val);
                                }}
                                className="min-w-0 max-w-[130px] text-[11px] font-black text-slate-800 bg-white border border-amber-300 rounded-md px-1.5 py-0.5 outline-none focus:ring-1 focus:ring-amber-400 cursor-pointer truncate"
                              >
                                {TRACKING_STATUSES.map(st => (
                                  <option key={st} value={st}>{st}</option>
                                ))}
                              </select>
                          </div>
                          <div className="flex items-center gap-1.5 min-w-0">
                              <MapPin className="h-4 w-4 text-rose-500 shrink-0" />
                              <input
                                type="text"
                                value={inlineLocations[trip.trip_id] ?? trip.tracking_location ?? trip.source_city ?? ''}
                                onChange={(e) => setInlineLocations(prev => ({ ...prev, [trip.trip_id]: e.target.value }))}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    saveInlineTracking(trip);
                                  }
                                }}
                                onBlur={() => {
                                  const draft = inlineLocations[trip.trip_id];
                                  if (draft !== undefined && draft.trim().toUpperCase() !== (trip.tracking_location || '').trim().toUpperCase()) {
                                    saveInlineTracking(trip);
                                  }
                                }}
                                placeholder="Type morning location..."
                                className="min-w-0 flex-1 bg-white border border-amber-300 rounded-lg px-2 py-1 text-xs font-bold text-slate-800 uppercase placeholder:normal-case placeholder:font-normal focus:ring-2 focus:ring-amber-300 outline-none"
                              />
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => saveInlineTracking(trip)}
                                disabled={savingTrackingId === trip.trip_id}
                                title="Save Morning Location"
                                className={`p-1.5 rounded-lg border transition shrink-0 cursor-pointer ${
                                  savedTrackingId === trip.trip_id
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-white hover:bg-amber-100 text-amber-800 border-amber-300'
                                }`}
                              >
                                {savingTrackingId === trip.trip_id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : savedTrackingId === trip.trip_id ? (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                ) : (
                                  <Save className="h-3.5 w-3.5" />
                                )}
                              </button>
                          </div>
                          <div className="grid grid-cols-[90px_1fr] gap-2 pt-0.5 min-w-0">
                              <div className="min-w-0">
                                <div className="flex items-center justify-between mb-0.5">
                                  <span className="text-[9px] font-bold text-amber-800 uppercase">YSD KMS</span>
                                  {trip.ysd_source === 'GPS' && (
                                    <span className="text-[8px] font-extrabold bg-emerald-100 text-emerald-700 px-1 rounded">GPS</span>
                                  )}
                                </div>
                                <input
                                  type="text"
                                  value={inlineYsdKms[trip.trip_id] ?? trip.yesterday_km ?? ''}
                                  onChange={(e) => setInlineYsdKms(prev => ({ ...prev, [trip.trip_id]: e.target.value }))}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      saveInlineTracking(trip);
                                    }
                                  }}
                                  onBlur={() => {
                                    const draft = inlineYsdKms[trip.trip_id];
                                    if (draft !== undefined && draft.trim() !== String(trip.yesterday_km || '').trim()) {
                                      saveInlineTracking(trip);
                                    }
                                  }}
                                  placeholder="YSD KM"
                                  className="w-full bg-white border border-amber-300 rounded-lg px-2 py-1 text-[11px] font-bold text-slate-800 placeholder:font-normal focus:ring-2 focus:ring-amber-300 outline-none"
                                />
                              </div>
                              <div className="min-w-0">
                                <span className="text-[9px] font-bold text-amber-800 uppercase block mb-0.5">Reason</span>
                                <input
                                  type="text"
                                  value={inlineReasons[trip.trip_id] ?? trip.tracking_reason ?? ''}
                                  onChange={(e) => setInlineReasons(prev => ({ ...prev, [trip.trip_id]: e.target.value }))}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      saveInlineTracking(trip);
                                    }
                                  }}
                                  onBlur={() => {
                                    const draft = inlineReasons[trip.trip_id];
                                    if (draft !== undefined && draft.trim().toUpperCase() !== String(trip.tracking_reason || '').trim().toUpperCase()) {
                                      saveInlineTracking(trip);
                                    }
                                  }}
                                  placeholder="Reason..."
                                  className="w-full bg-white border border-amber-300 rounded-lg px-2 py-1 text-[11px] font-bold text-slate-800 uppercase placeholder:normal-case placeholder:font-normal focus:ring-2 focus:ring-amber-300 outline-none"
                                />
                              </div>
                          </div>
                      </div>
                    </td>

                    <td className="p-4">
                      <div className="space-y-1.5">
                        <StatusTag status={trip.pod_status} deliveryDate={trip.actual_delivery_date} />
                        <div>
                          <input type="file" className="w-44 text-xs text-gray-500 file:mr-2 file:py-1 file:px-2.5 file:rounded-full file:border-0 file:text-[10px] file:font-semibold file:bg-slate-100 file:text-slate-700 hover:file:bg-slate-200 transition cursor-pointer" onChange={(e) => setPodFiles({...podFiles, [trip.trip_id]: e.target.files[0]})} />
                        </div>
                      </div>
                    </td>

                    <td className="p-4">
                      <div className="flex flex-col gap-1.5 min-w-[150px]">
                          <div className="flex gap-1.5">
                              <button onClick={() => setEditModal({isOpen: true, tripData: { ...trip, eway_bill: trip.eway_bill || '', eway_bill_expiry: trip.eway_bill_expiry ? String(trip.eway_bill_expiry).slice(0, 10) : '' }})} className="flex-1 bg-white text-slate-700 px-2.5 py-1.5 rounded-lg font-semibold hover:bg-gray-50 shadow-sm text-xs transition flex items-center justify-center gap-1 border border-gray-200 cursor-pointer"><Edit className="h-3 w-3"/> Edit</button>
                              <button onClick={() => handleForceDelete(trip.trip_id, trip.tracking_number)} className="bg-rose-50 text-rose-600 px-2.5 py-1.5 rounded-lg font-semibold hover:bg-rose-100 shadow-sm text-xs transition flex items-center justify-center border border-rose-200 cursor-pointer" title="Force Delete Trip"><Trash2 className="h-3 w-3"/></button>
                          </div>
                          <button onClick={() => openTrackingModal(trip)} className="bg-blue-50 border border-blue-200 text-blue-800 px-2.5 py-1.5 rounded-lg font-bold hover:bg-blue-100 shadow-sm text-xs transition flex items-center justify-center gap-1 cursor-pointer">
                            <Navigation className="h-3 w-3"/> Daily Tracking
                          </button>
                          <button onClick={() => openReceiptModal(trip)} className="bg-slate-900 text-white px-2.5 py-1.5 rounded-lg font-semibold hover:bg-slate-800 shadow-sm text-xs transition flex items-center justify-center gap-1 cursor-pointer"><Printer className="h-3 w-3"/> Receipt</button>
                          <button onClick={() => handleOpenCompleteModal(trip)} className="bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1.5 rounded-lg font-bold shadow-sm text-xs transition flex items-center justify-center gap-1 cursor-pointer">
                            <CheckCircle2 className="h-3 w-3"/> Complete Trip
                          </button>
                      </div>
                    </td>

                  </tr>
                ))}
                {!processedTrips.length && (
                  <tr><td className="p-12 text-center text-gray-500" colSpan="6">No active trips found.</td></tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* MODAL 1: DAILY MANUAL TRACKING MODAL */}
      {trackingModal.isOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl overflow-hidden flex flex-col p-6 animate-in zoom-in-95">
             <div className="flex justify-between items-center border-b pb-4 mb-5">
                <div>
                    <h3 className="font-bold text-xl text-slate-800 flex items-center gap-2">
                      <Navigation className="h-5 w-5 text-blue-600"/> Daily Tracking Entry
                    </h3>
                    <p className="text-xs text-gray-500 font-semibold mt-1">Vehicle: {trackingModal.vehicle_number}</p>
                </div>
                <button onClick={() => setTrackingModal({isOpen: false})} className="p-1.5 hover:bg-gray-100 rounded-lg text-gray-500 cursor-pointer transition"><X className="h-5 w-5"/></button>
             </div>

             <div className="space-y-5">
                <div>
                    <label className="text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5 block">Current Location (City/Area)</label>
                    <div className="relative">
                        <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
                        <input 
                            type="text" 
                            className="w-full border border-gray-300 rounded-xl p-3 pl-10 text-sm font-bold text-slate-800 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 uppercase"
                            placeholder="e.g., JAIPUR"
                            value={trackingModal.tracking_location}
                            onChange={(e) => setTrackingModal({...trackingModal, tracking_location: e.target.value})}
                        />
                    </div>
                </div>

                <div>
                    <label className="text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5 block">Operational Status</label>
                    <div className="grid grid-cols-2 gap-2">
                        {TRACKING_STATUSES.map(status => (
                            <button
                                key={status}
                                onClick={() => setTrackingModal({...trackingModal, tracking_status: status})}
                                className={`p-2.5 rounded-lg text-xs font-bold border transition-all cursor-pointer ${trackingModal.tracking_status === status ? 'bg-blue-600 text-white border-blue-600 shadow-md' : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'}`}
                            >
                                {status}
                            </button>
                        ))}
                    </div>
                </div>
             </div>

             <div className="flex justify-end gap-3 pt-6 mt-2 border-t">
                <button onClick={() => setTrackingModal({isOpen: false})} className="px-5 py-2.5 rounded-xl font-bold text-gray-600 hover:bg-gray-100 text-sm cursor-pointer transition">Cancel</button>
                <button onClick={saveTrackingUpdate} className="flex items-center gap-2 text-white px-6 py-2.5 rounded-xl font-bold text-sm shadow-sm transition bg-emerald-600 hover:bg-emerald-700 cursor-pointer">
                    <Save className="h-4 w-4" /> Save Tracking
                </button>
             </div>
          </div>
        </div>
      )}

      {/* MODAL 2: FINANCE RECEIPT MODAL */}
      {receiptModal.isOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-4xl rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[95vh] animate-in fade-in zoom-in-95 duration-200">
            <div className="flex justify-between items-center p-5 border-b bg-gray-50">
               <h3 className="font-bold text-lg text-slate-800">Financial Settlement & Receipt</h3>
               <button onClick={() => setReceiptModal({isOpen: false, trip: null})} className="p-2 hover:bg-gray-200 rounded-lg text-gray-500 transition cursor-pointer"><X className="h-5 w-5" /></button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 bg-gray-100 print:overflow-visible print:max-h-none print:p-0 print:bg-white">
               <div ref={receiptRef} className="print-sheet-container bg-white p-10 mx-auto shadow-sm border border-gray-200 rounded-xl max-w-3xl print:p-0 print:border-none print:shadow-none">
                  <div className="border-b-2 border-slate-900 pb-6 mb-8 flex justify-between items-end">
                      <div><h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">{currentComp.name}</h1><p className="text-gray-500 mt-1 font-medium text-sm">Logistics & Transportation Services</p></div>
                      <div className="text-right"><h2 className="text-xl font-bold text-gray-800">FREIGHT RECEIPT</h2><p className="text-sm font-semibold text-gray-500 mt-1">TRK: {receiptModal.trip.tracking_number}</p>{activeCharges.bill_no && finance.bill_no && (<p className="text-sm font-bold text-blue-700 mt-1 uppercase tracking-wide">BILL NO: {finance.bill_no}</p>)}</div>
                  </div>
                  
                  <div className="grid grid-cols-2 gap-8 mb-6 text-sm">
                      <div className="space-y-3">
                        <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Date of Dispatch:</span> <span className="font-bold">{receiptModal.trip.trip_start_date || '-'}</span></div>
                        <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Vehicle No:</span> <span className="font-bold text-base">{receiptModal.trip.vehicle_number}</span></div>
                        <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Route:</span> <span className="font-bold">{receiptModal.trip.source_city} → {receiptModal.trip.destination_city}</span></div>
                        <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Bank Account:</span> <span className="font-bold text-blue-700">{finance.bank_account || 'N/A'}</span></div>
                      </div>
                      <div className="space-y-3">
                        <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Billed To (Party):</span> <span className="font-bold">{receiptModal.trip.party_name || 'N/A'}</span></div>
                        <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">Owner Name:</span> <span className="font-bold">{receiptModal.trip.owner_name || 'N/A'}</span></div>
                        <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">GTA Name:</span> <span className="font-bold">{receiptModal.trip.gta_name || 'N/A'}</span></div>
                        <div className="flex justify-between border-b pb-2"><span className="text-gray-500 font-medium">LR / Bilty No:</span> <span className="font-bold">{receiptModal.trip.lr_no || 'N/A'}</span></div>
                      </div>
                  </div>

                  <div className="print:hidden mb-6 bg-blue-50 p-3 rounded-lg border border-blue-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                     <label className="text-xs font-bold text-blue-900 uppercase whitespace-nowrap">Select Deposit Bank Account:</label>
                     <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
                         <select className="border border-blue-200 bg-white p-2 rounded-lg text-sm font-bold text-blue-800 outline-none cursor-pointer flex-1" value={isCustomBank ? 'Other' : finance.bank_account} onChange={e => setFinance({...finance, bank_account: e.target.value === 'Other' ? '' : e.target.value})}>
                            {PRESET_BANKS.map(bank => <option key={bank} value={bank}>{bank}</option>)}
                            <option value="Other">Other (Custom)</option>
                         </select>
                         {isCustomBank && <input type="text" placeholder="Custom bank..." className="border border-blue-300 p-2 rounded-lg text-sm font-bold text-blue-900 w-full sm:w-48" value={finance.bank_account} onChange={e => setFinance({...finance, bank_account: e.target.value})} />}
                     </div>
                  </div>

                  <h3 className="font-bold text-base mb-4 text-slate-800 uppercase tracking-wide border-b pb-2">Financial Settlement</h3>
                  <div className="grid grid-cols-2 gap-x-12 gap-y-6">
                      <div>
                        <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3">Additions (+)</h4>
                        <div className="flex justify-between items-center border-b border-gray-100 pb-2 mb-2"><span className="text-sm font-semibold text-gray-700">Total Freight (₹)</span><input className="border p-1.5 rounded w-32 text-right font-bold print:border-0 print:p-0 print:bg-transparent" type="number" value={finance.freight_amount || ''} onChange={e => handleFinanceChange('freight_amount', e.target.value)} /></div>
                        
                        <div className="border-b border-gray-100 pb-2 mb-2">
                          <div className="flex justify-between items-center"><label className="flex items-center gap-2 text-sm font-semibold text-gray-700 cursor-pointer"><input type="checkbox" checked={activeCharges.loading} onChange={() => toggleCharge('loading')} className="rounded print:hidden" /> Loading/Unloading</label>{activeCharges.loading ? <input className="border p-1.5 rounded w-32 text-right font-bold print:border-0 print:p-0 print:bg-transparent" type="number" value={finance.loading_charge} onChange={e => handleFinanceChange('loading_charge', e.target.value)} /> : <span className="w-32 text-right text-gray-400 print:hidden">Excluded</span>}</div>
                          {activeCharges.loading && <label className="flex items-center gap-1.5 text-[11px] text-gray-500 mt-1 print:hidden pl-5"><input type="checkbox" checked={finance.include_loading_in_gst} onChange={e => handleFinanceChange('include_loading_in_gst', e.target.checked)} className="rounded" /> Include in GST</label>}
                        </div>

                        <div className="border-b border-gray-100 pb-2 mb-2">
                          <div className="flex justify-between items-center"><label className="flex items-center gap-2 text-sm font-semibold text-gray-700 cursor-pointer"><input type="checkbox" checked={activeCharges.holding} onChange={() => toggleCharge('holding')} className="rounded print:hidden" /> Rate Difference</label>{activeCharges.holding ? <input className="border p-1.5 rounded w-32 text-right font-bold print:border-0 print:p-0 print:bg-transparent" type="number" value={finance.holding_charge} onChange={e => handleFinanceChange('holding_charge', e.target.value)} /> : <span className="w-32 text-right text-gray-400 print:hidden">Excluded</span>}</div>
                          {activeCharges.holding && <label className="flex items-center gap-1.5 text-[11px] text-gray-500 mt-1 print:hidden pl-5"><input type="checkbox" checked={finance.include_holding_in_gst} onChange={e => handleFinanceChange('include_holding_in_gst', e.target.checked)} className="rounded" /> Include in GST</label>}
                        </div>

                        <div className="flex justify-between items-center border-b border-gray-100 pb-2 mb-2 bg-slate-50/50 print:bg-transparent px-1 rounded"><label className="flex items-center gap-2 text-sm font-bold text-gray-900 cursor-pointer"><input type="checkbox" checked={finance.gst_enabled} onChange={e => handleFinanceChange('gst_enabled', e.target.checked)} className="rounded text-emerald-600 print:hidden" /> GST (18%)</label>{finance.gst_enabled ? <input className="border p-1.5 rounded w-32 text-right font-bold print:border-0 print:p-0 print:bg-transparent text-emerald-600" type="number" value={finance.gst} onChange={e => handleFinanceChange('gst', e.target.value)} /> : <span className="w-32 text-right text-gray-400 print:hidden">Unchecked</span>}</div>
                        <div className="border-b border-gray-100 pb-2">
                          <div className="flex justify-between items-center"><label className="flex items-center gap-2 text-sm font-semibold text-gray-700 cursor-pointer"><input type="checkbox" checked={activeCharges.bill_no} onChange={() => toggleCharge('bill_no')} className="rounded print:hidden" /> Bill Number</label>{activeCharges.bill_no ? <input className={`border p-1.5 rounded w-32 font-bold print:hidden ${billNoError ? 'border-rose-400 text-rose-700 bg-rose-50' : 'text-blue-700'}`} type="text" value={finance.bill_no} onChange={e => handleFinanceChange('bill_no', e.target.value)} /> : <span className="w-32 text-right text-gray-400 print:hidden">Excluded</span>}</div>
                          {billNoError && activeCharges.bill_no && <p className="text-xs font-bold text-rose-600 mt-1 text-right print:hidden">{billNoError}</p>}
                        </div>
                      </div>

                      <div>
                        <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3">Deductions (-)</h4>
                        <div className="border-b border-gray-100 pb-2 mb-2">
                           <div className="flex justify-between items-center mb-2"><label className="text-sm font-semibold text-gray-700 flex items-center gap-2">Advance Received <button onClick={() => addArrayRow('advance_details', {date:'', amount:''})} className="flex items-center gap-1 text-blue-700 bg-blue-100 px-2 py-0.5 rounded text-xs print:hidden font-bold"><PlusCircle className="h-3 w-3" /> Add</button></label></div>
                           {finance.advance_details.map((adv, idx) => (
                              <div key={idx} className="flex justify-between items-center mb-1 gap-2 text-sm">
                                 <input type="date" className="border p-1 rounded text-xs text-gray-500 w-[110px]" value={adv.date} onChange={e => handleArrayChange('advance_details', idx, 'date', e.target.value)} />
                                 <div className="flex items-center gap-1"><input type="number" className="border p-1.5 rounded w-[100px] text-right font-bold text-rose-600" value={adv.amount || ''} onChange={e => handleArrayChange('advance_details', idx, 'amount', e.target.value)} placeholder="₹" />{idx > 0 && <button onClick={() => removeArrayRow('advance_details', idx)} className="text-rose-400 print:hidden p-1"><X className="h-4 w-4"/></button>}</div>
                              </div>
                           ))}
                        </div>
                        <div className="flex justify-between items-center border-b border-gray-100 pb-2 mb-2"><label className="text-sm font-semibold text-gray-700">TDS (₹)</label><input className="border p-1.5 rounded w-[100px] text-right font-bold text-rose-600" type="number" value={finance.tds || ''} onChange={e => handleFinanceChange('tds', e.target.value)} /></div>
                        <div className="flex justify-between items-center border-b border-gray-100 pb-2"><input className="text-sm font-semibold text-gray-700 border-b border-dashed w-32 bg-transparent outline-none" placeholder="Extra Deduction..." /><input className="border p-1.5 rounded w-[100px] text-right font-bold text-rose-600" type="number" value={finance.extra_deduction || ''} onChange={e => handleFinanceChange('extra_deduction', e.target.value)} /></div>
                      </div>
                      
                      {/* 🌟 FIXED: Balance correctly calculated without causing ReferenceError */}
                      <div className="col-span-2 mt-4 p-4 border-2 border-slate-900 rounded-lg flex justify-between items-center bg-emerald-50/30">
                        <span className="font-extrabold text-lg text-slate-900">NET BALANCE PAYABLE</span>
                        <span className="font-extrabold text-2xl text-emerald-600">₹{balancePayment.toFixed(2)}</span>
                      </div>
                  </div>

                  <h3 className="font-bold text-base mb-4 mt-8 text-slate-800 uppercase tracking-wide border-b pb-2">Operational Tracking (Internal)</h3>
                  <div className="grid grid-cols-2 gap-x-8 gap-y-4">
                      <div className="bg-gray-50 border border-gray-200 rounded-xl p-6 print:p-0 print:border-none">
                          <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3">Diesel & Fastag (Estimates)</h4>
                          <div className="flex justify-between items-center border-b border-gray-200 pb-2 mb-2">
                              <label className="text-sm font-semibold text-gray-700">Total KM Traveled</label>
                              <input className="border border-gray-300 p-1.5 rounded w-28 text-right font-bold text-slate-700 print:border-none print:p-0 print:bg-transparent" type="number" value={finance.total_km || ''} onChange={handleKmChange} />
                          </div>
                          <div className="flex justify-between items-center border-b border-gray-200 pb-2 mb-2">
                              <span className="text-sm font-semibold text-gray-700">Diesel Required (Est/Act)</span>
                              <div className="flex items-center gap-1">
                                  <input className="border border-gray-300 p-1.5 rounded w-28 text-right font-bold text-slate-900 print:border-none print:p-0 print:bg-transparent focus:ring-2 focus:ring-blue-100 outline-none" type="number" step="any" value={finance.diesel_liters_needed || ''} onChange={e => handleFinanceChange('diesel_liters_needed', e.target.value)} />
                                  <span className="font-bold text-slate-900 text-sm">Liters</span>
                              </div>
                          </div>
                          <div className="flex justify-between items-center border-b border-gray-200 pb-2">
                              <span className="text-sm font-semibold text-gray-700">Fastag (Est/Act)</span>
                              <div className="flex items-center gap-1">
                                  <span className="font-bold text-slate-900 text-sm">₹</span>
                                  <input className="border border-gray-300 p-1.5 rounded w-28 text-right font-bold text-slate-900 print:border-none print:p-0 print:bg-transparent focus:ring-2 focus:ring-blue-100 outline-none" type="number" step="any" value={finance.fastag_estimate || ''} onChange={e => handleFinanceChange('fastag_estimate', e.target.value)} />
                              </div>
                          </div>
                      </div>

                      <div className="bg-amber-50 border border-amber-200 rounded-xl p-6 print:p-0 print:border-none">
                          <div className="flex justify-between items-center mb-3">
                              <h4 className="text-xs font-bold text-amber-800 uppercase tracking-wider">Actual Fastag Logs</h4>
                              <button onClick={() => addArrayRow('fastag_details', {date:'', place:'', amount:''})} className="flex items-center gap-1 text-amber-700 bg-amber-200/50 px-2 py-0.5 rounded text-xs print:hidden font-bold"><PlusCircle className="h-3 w-3" /> Add Toll</button>
                          </div>
                          
                          <div className="flex justify-between items-center mb-4 bg-white p-2.5 rounded-lg border border-amber-200 shadow-sm print:hidden">
                              <span className="text-xs font-bold text-slate-700">Manual Lumpsum Fastag (₹)</span>
                              <input 
                                 type="number" 
                                 className="border border-amber-300 p-1.5 rounded w-[100px] text-right font-bold text-rose-600 focus:outline-none focus:ring-2 focus:ring-amber-200" 
                                 placeholder="₹"
                                 value={manualFastagEntry.amount} 
                                 onChange={e => handleManualFastagChange(e.target.value)} 
                              />
                          </div>

                          {parseFloat(manualFastagEntry.amount) > 0 && (
                            <div className="flex justify-between items-center mb-3 bg-white p-2 rounded-lg border border-amber-200 print:bg-transparent print:border-none print:p-0 hidden print:flex">
                               <span className="text-xs font-bold text-slate-700">Manual Lumpsum Fastag</span>
                               <span className="font-bold text-rose-600 text-sm">₹{manualFastagEntry.amount}</span>
                            </div>
                          )}

                          {excelFastagLogs.map((f, i) => {
                              const realIdx = finance.fastag_details.indexOf(f);
                              return (
                                <div key={realIdx} className="flex justify-between items-center mb-1.5 gap-2 text-sm">
                                   <input type="date" className="border border-amber-200 p-1 rounded text-[10px] text-gray-700 w-[95px] print:border-none" value={f.date || ''} onChange={e => handleArrayChange('fastag_details', realIdx, 'date', e.target.value)} />
                                   <input type="text" placeholder="Location (Opt)..." className="border border-amber-200 p-1 rounded text-xs w-[100px] print:border-none" value={f.place || ''} onChange={e => handleArrayChange('fastag_details', realIdx, 'place', e.target.value)} />
                                   <div className="flex items-center gap-1"><input type="number" className="border border-amber-200 p-1.5 rounded w-[70px] text-right font-bold text-rose-600 print:border-none print:p-0" value={f.amount || ''} onChange={e => handleArrayChange('fastag_details', realIdx, 'amount', e.target.value)} placeholder="₹" /><button onClick={() => removeArrayRow('fastag_details', realIdx)} className="text-rose-400 print:hidden p-0.5"><X className="h-4 w-4"/></button></div>
                                </div>
                              );
                          })}
                          {excelFastagLogs.length === 0 && <span className="text-xs text-gray-400 italic">No Excel toll logs added</span>}
                          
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
                          <div className="flex justify-between items-center border-b border-gray-200 pb-2"><span className="font-semibold text-gray-700">Driver Advance (₹3.5/km)</span><span className="font-bold text-slate-900">₹{receiptModal.trip?.driver_advance || 0}</span></div>
                          <div className="flex justify-between items-center border-b border-gray-200 pb-2"><span className="font-semibold text-gray-700">Remaining Balance (₹1.0/km)</span><span className="font-bold text-slate-900">₹{receiptModal.trip?.driver_remaining || 0}</span></div>
                          <div className="flex justify-between items-center border-b border-gray-200 pb-2 col-span-2 bg-blue-100 p-2 rounded"><span className="font-extrabold text-gray-900">Total Driver Pay (₹4.5/km)</span><span className="font-extrabold text-slate-700">₹{receiptModal.trip?.driver_total || 0}</span></div>
                      </div>

                      <form onSubmit={handleAddHisaab} className="print:hidden bg-gray-50 border border-gray-200 rounded-xl p-4 mb-4 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-6 gap-3">
                          <div>
                              <label className="block text-[11px] font-bold text-gray-600 mb-1">Amount (₹)</label>
                              <input type="number" step="any" value={hAmount} onChange={(e) => setHAmount(e.target.value)} required placeholder="Amt" className="w-full p-2 bg-white border border-gray-200 rounded text-sm font-bold" />
                          </div>
                          <div>
                              <label className="block text-[11px] font-bold text-gray-600 mb-1">Date</label>
                              <input type="date" value={hDate} onChange={(e) => setHDate(e.target.value)} required className="w-full p-2 bg-white border border-gray-200 rounded text-sm font-bold" />
                          </div>
                          <div>
                              <label className="block text-[11px] font-bold text-gray-600 mb-1">Reason / Category</label>
                              <select value={hCategory} onChange={(e) => setHCategory(e.target.value)} className="w-full p-2 bg-white border border-gray-200 rounded text-sm font-bold">
                                  <option value="Diesel">Diesel</option>
                                  <option value="Fastag">Fastag</option>
                                  <option value="Driver Advance">Driver Advance</option>
                                  <option value="Miscellaneous">Miscellaneous</option>
                              </select>
                          </div>

                          {hCategory === 'Diesel' ? (
                              <>
                                  <div>
                                      <label className="block text-[11px] font-bold text-gray-600 mb-1">Liters</label>
                                      <input type="number" step="any" value={hLiters} onChange={(e) => setHLiters(e.target.value)} placeholder="Ltrs" className="w-full p-2 bg-white border border-gray-200 rounded text-sm font-bold" />
                                  </div>
                                  <div className="sm:col-span-2">
                                      <label className="block text-[11px] font-bold text-gray-600 mb-1">Pump / Place</label>
                                      <input type="text" value={hPlace} onChange={(e) => setHPlace(e.target.value)} placeholder="Location name" className="w-full p-2 bg-white border border-gray-200 rounded text-sm font-bold" />
                                  </div>
                              </>
                          ) : (
                              <div className="sm:col-span-3">
                                  <label className="block text-[11px] font-bold text-gray-600 mb-1">Remarks / Note</label>
                                  <input type="text" value={hReason} onChange={(e) => setHReason(e.target.value)} placeholder="Optional details..." className="w-full p-2 bg-white border border-gray-200 rounded text-sm font-bold" />
                              </div>
                          )}

                          <div className="sm:col-span-2 md:col-span-6 flex justify-end">
                              <button type="submit" className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-4 py-2 rounded text-sm flex items-center gap-1.5 transition cursor-pointer">
                                  <Plus className="h-4 w-4"/> Add Hisaab Entry
                              </button>
                          </div>
                      </form>

                      <div className="border border-gray-200 rounded-xl overflow-hidden bg-white">
                          <table className="w-full text-left text-xs">
                              <thead className="bg-slate-100 text-slate-700 uppercase font-bold border-b border-gray-200">
                                  <tr>
                                      <th className="p-2.5">Date</th>
                                      <th className="p-2.5">Category</th>
                                      <th className="p-2.5">Details (Liters / Place / Note)</th>
                                      <th className="p-2.5 text-right">Amount</th>
                                      <th className="p-2.5 w-10 text-center print:hidden">Action</th>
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
                                          <td className="p-2.5 text-center print:hidden">
                                              <button onClick={(e) => { e.preventDefault(); handleDeleteHisaab(idx); }} className="text-rose-400 hover:text-rose-600 hover:bg-rose-50 p-1 rounded transition cursor-pointer">
                                                  <Trash2 className="h-4 w-4" />
                                              </button>
                                          </td>
                                      </tr>
                                  ))}
                                  {hisaabEntries.length === 0 && (
                                      <tr>
                                          <td colSpan="5" className="p-4 text-center text-gray-400 italic">No driver hisaab entries recorded yet.</td>
                                      </tr>
                                  )}
                              </tbody>
                          </table>
                      </div>
                  </div>

                  {receiptModal.trip?.telemetry?.lat && (
                    <div className="mt-8 border-2 border-slate-900 rounded-lg p-4 bg-white print:border-2 print:border-slate-900 print:break-inside-avoid">
                        <h3 className="font-bold text-base mb-3 text-slate-800 uppercase tracking-wide border-b border-slate-200 pb-2">Geospatial Tracking Record</h3>
                        <div className="flex flex-col sm:flex-row gap-4">
                            <div className="w-full sm:w-1/2 h-[200px] border border-gray-300 rounded overflow-hidden z-0 relative">
                                <MapContainer center={[receiptModal.trip.telemetry.lat, receiptModal.trip.telemetry.lng]} zoom={13} style={{ height: "100%", width: "100%", zIndex: 0 }} zoomControl={false} dragging={false} scrollWheelZoom={false}>
                                   <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                                   <Marker position={[receiptModal.trip.telemetry.lat, receiptModal.trip.telemetry.lng]} />
                                </MapContainer>
                            </div>
                            <div className="w-full sm:w-1/2 space-y-2 text-sm text-slate-700">
                                <div className="flex justify-between border-b pb-1"><strong>Status:</strong> <span className="font-bold text-emerald-600">{receiptModal.trip.telemetry.status}</span></div>
                                <div className="flex justify-between border-b pb-1"><strong>Speed:</strong> <span>{receiptModal.trip.telemetry.speed} km/h</span></div>
                                <div className="flex justify-between border-b pb-1"><strong>Fuel Level:</strong> <span className="font-bold">{receiptModal.trip.telemetry.fuel_level} L</span></div>
                                <div className="flex justify-between pb-1"><strong>Coordinates:</strong> <span>{receiptModal.trip.telemetry.lat.toFixed(4)}, {receiptModal.trip.telemetry.lng.toFixed(4)}</span></div>
                            </div>
                        </div>
                    </div>
                  )}

               </div>
            </div>

            <div className="p-5 border-t bg-white flex justify-end gap-4 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)]">
               <button onClick={handlePrint} className="flex items-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 px-6 py-2.5 rounded-lg font-bold transition cursor-pointer"><Printer className="h-5 w-5"/> Print Receipt</button>
               <button onClick={handleSaveFinance} className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-8 py-2.5 rounded-lg font-bold shadow-sm transition cursor-pointer"><Save className="h-5 w-5"/> Save Financial Ledger</button>
            </div>
          </div>
        </div>
      )}

      {/* 🌟 MODAL 3: COMPLETE TRIP STATUS MODAL */}
      {completeModal.isOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-in fade-in zoom-in-95">
             <div className="flex justify-between items-center border-b p-6 pb-4 shrink-0">
                <h3 className="font-bold text-lg text-slate-800">Complete Trip Checklist</h3>
                <button onClick={() => setCompleteModal({isOpen: false, trip: null})} className="p-1.5 hover:bg-gray-100 rounded-lg text-gray-500 cursor-pointer"><X className="h-5 w-5"/></button>
             </div>
             
             <div className="overflow-y-auto p-6 pt-4 space-y-5">
             <p className="text-sm text-gray-600">Confirm status for trip <strong>{completeModal.trip?.tracking_number}</strong> before marking as completed:</p>

             <div className="space-y-4">
                {/* 🌟 Reported at Location / Waiting Date (Fully Optional) */}
                <div>
                   <label className="text-xs font-bold text-gray-700 block mb-1">Reported at Destination / Waiting Date (Optional)</label>
                   <input 
                     type="date" 
                     className="w-full border border-gray-300 rounded-lg p-2.5 text-xs text-gray-700 outline-none focus:ring-2 focus:ring-blue-100" 
                     value={completeModal.reported_date || ''} 
                     onChange={e => setCompleteModal({...completeModal, reported_date: e.target.value})} 
                     title="When the vehicle arrived at destination or entered the waiting line"
                   />
                   <span className="text-[10px] text-gray-400 mt-0.5 block">When truck reached destination or waiting queue.</span>
                </div>

                {/* 🌟 Actual Unloading Date (Fully Optional) */}
                <div>
                   <label className="text-xs font-bold text-gray-700 block mb-1">Actual Unloading Date (Optional)</label>
                   <input 
                     type="date" 
                     className="w-full border border-gray-300 rounded-lg p-2.5 text-xs text-gray-700 outline-none focus:ring-2 focus:ring-blue-100" 
                     value={completeModal.unloading_date || ''} 
                     onChange={e => setCompleteModal({...completeModal, unloading_date: e.target.value})} 
                   />
                   <span className="text-[10px] text-gray-400 mt-0.5 block">When the truck completed cargo offloading.</span>
                </div>

                <label className="flex items-center gap-3 p-3 rounded-xl border border-gray-200 bg-gray-50 cursor-pointer hover:border-blue-300 transition">
                   <input type="checkbox" className="h-5 w-5 rounded text-blue-600 focus:ring-blue-500 cursor-pointer" checked={completeModal.trip_unloaded} onChange={e => setCompleteModal({...completeModal, trip_unloaded: e.target.checked})} />
                   <div>
                      <span className="font-bold text-slate-800 text-sm block">Trip Unloaded</span>
                      <span className="text-xs text-gray-500">Confirm the vehicle has been unloaded at destination.</span>
                   </div>
                </label>

                <div className="p-3 rounded-xl border border-gray-200 bg-gray-50 flex flex-col gap-2 transition hover:border-blue-300">
                    <span className="font-bold text-slate-800 text-sm">Log Final Payment</span>
                    <div className="flex flex-col gap-2 mt-1">
                        <span className="text-xs text-slate-500 font-bold">Current Pending Balance: <span className="text-blue-600">₹{parseFloat(completeModal.trip?.balance_payment ?? completeModal.trip?.freight_amount ?? 0).toFixed(2)}</span></span>
                        {parseFloat(completeModal.trip?.balance_payment ?? completeModal.trip?.freight_amount ?? 0) <= 0 ? (
                            <span className="text-xs font-bold text-emerald-700 bg-emerald-100 p-2 rounded-lg text-center block w-full mt-1 border border-emerald-200">
                                ✓ Balance is fully paid.
                            </span>
                        ) : (
                            <>
                              <div className="flex gap-2">
                                  <input type="number" placeholder="Amount Received (₹)" className="w-full border border-gray-300 rounded p-2 text-sm text-gray-700 outline-none focus:border-blue-400 font-bold" value={completeModal.cleared_amount} onChange={e => setCompleteModal({...completeModal, cleared_amount: e.target.value})} />
                                  <input type="date" className="w-full border border-gray-300 rounded p-2 text-sm text-gray-700 outline-none focus:border-blue-400" value={completeModal.cleared_date} onChange={e => setCompleteModal({...completeModal, cleared_date: e.target.value})} />
                              </div>
                              <p className="text-[10px] text-gray-500 leading-tight">Payments added here will automatically update the receipt and deduct from the balance.</p>
                            </>
                        )}
                    </div>
                </div>
                
                <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/50 flex flex-col gap-3 mt-2">
                    <label className="font-bold text-blue-900 text-sm">POD Tracking Stage</label>
                    <select className="border border-blue-300 rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-blue-400 outline-none w-full bg-white font-semibold text-slate-700 cursor-pointer" value={completeModal.pod_status} onChange={e => setCompleteModal({...completeModal, pod_status: e.target.value})}>
                       <option value="Pending">Pending (Not received yet)</option>
                       <option value="Received">Received at Office</option>
                       <option value="Forwarded">Forwarded to Party</option>
                       <option value="Client Received">Received by Party</option>
                    </select>

                    <div className="space-y-2 mt-1">
                        {['Received', 'Forwarded', 'Client Received'].includes(completeModal.pod_status) && (
                            <div className="flex items-center justify-between bg-white p-2.5 rounded-lg border border-gray-200 shadow-sm">
                               <span className="text-xs font-semibold text-gray-600">Office Arrival:</span>
                               <input type="date" className="border border-gray-300 rounded p-1 text-xs text-gray-700 outline-none focus:border-blue-400" value={completeModal.pod_arrived_office_date} onChange={e => setCompleteModal({...completeModal, pod_arrived_office_date: e.target.value})} />
                            </div>
                        )}
                        {['Forwarded', 'Client Received'].includes(completeModal.pod_status) && (
                            <div className="flex items-center justify-between bg-white p-2.5 rounded-lg border border-gray-200 shadow-sm">
                               <span className="text-xs font-semibold text-gray-600">Forwarded:</span>
                               <input type="date" className="border border-gray-300 rounded p-1 text-xs text-gray-700 outline-none focus:border-blue-400" value={completeModal.pod_forwarded_client_date} onChange={e => setCompleteModal({...completeModal, pod_forwarded_client_date: e.target.value})} />
                            </div>
                        )}
                        {completeModal.pod_status === 'Client Received' && (
                            <div className="flex items-center justify-between bg-white p-2.5 rounded-lg border border-gray-200 shadow-sm">
                               <span className="text-xs font-semibold text-gray-600">Client Received:</span>
                               <input type="date" className="border border-gray-300 rounded p-1 text-xs text-gray-700 outline-none focus:border-blue-400" value={completeModal.pod_received_client_date} onChange={e => setCompleteModal({...completeModal, pod_received_client_date: e.target.value})} />
                            </div>
                        )}
                    </div>
                </div>
             </div>

             </div>
             <div className="flex justify-end gap-3 p-6 pt-4 border-t shrink-0">
                <button onClick={() => setCompleteModal({isOpen: false, trip: null})} className="px-4 py-2 rounded-lg font-semibold text-gray-600 hover:bg-gray-100 text-sm cursor-pointer">Cancel</button>
                <button onClick={handleConfirmCompleteTrip} className="bg-emerald-600 hover:bg-emerald-700 text-white px-6 py-2 rounded-lg font-bold text-sm shadow-sm transition cursor-pointer">Confirm & Complete</button>
             </div>
          </div>
        </div>
      )}

      {/* 🌟 MODAL 4: EDIT TRIP MODAL (WITH COMPLETE BUTTON IN FOOTER) */}
      {editModal.isOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl overflow-hidden flex flex-col">
            <div className="flex justify-between items-center p-5 border-b bg-gray-50">
              <h3 className="font-bold text-lg text-slate-800">Edit Trip: {editModal.tripData.tracking_number}</h3>
              <button onClick={() => setEditModal({isOpen: false, tripData: null})} className="p-2 hover:bg-gray-200 rounded-lg text-gray-500 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            
            <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4 h-96 overflow-y-auto">
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">Vehicle</label><input className="w-full border p-2.5 rounded-lg text-sm bg-gray-100 uppercase" value={editModal.tripData.vehicle_number} disabled /></div>
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">Launch Date</label><input type="date" className="w-full border p-2.5 rounded-lg text-sm" value={editModal.tripData.trip_start_date || ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, trip_start_date: e.target.value}})} /></div>
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">Source</label><input className="w-full border p-2.5 rounded-lg text-sm uppercase" value={editModal.tripData.source_city} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, source_city: e.target.value}})} /></div>
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">Destination</label><input className="w-full border p-2.5 rounded-lg text-sm uppercase" value={editModal.tripData.destination_city} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, destination_city: e.target.value}})} /></div>
                
                {/* Reported & Unloading Dates in Edit Modal */}
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-amber-800">Reported / Waiting Date</label>
                  <input type="date" className="w-full border border-amber-300 p-2.5 rounded-lg text-sm bg-amber-50/50" value={editModal.tripData.reported_date || ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, reported_date: e.target.value}})} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-emerald-800">Actual Unloading Date</label>
                  <input type="date" className="w-full border border-emerald-300 p-2.5 rounded-lg text-sm bg-emerald-50/50" value={editModal.tripData.unloading_date || ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, unloading_date: e.target.value}})} />
                </div>

                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">Party Name</label><input className="w-full border p-2.5 rounded-lg text-sm uppercase" value={editModal.tripData.party_name || ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, party_name: e.target.value}})} /></div>
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">Owner Name</label><input className="w-full border p-2.5 rounded-lg text-sm uppercase" value={editModal.tripData.owner_name || ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, owner_name: e.target.value}})} /></div>
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">GTA Name</label><input className="w-full border p-2.5 rounded-lg text-sm uppercase" value={editModal.tripData.gta_name || ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, gta_name: e.target.value}})} /></div>
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">LR / Bilty No</label><input className="w-full border p-2.5 rounded-lg text-sm uppercase" value={editModal.tripData.lr_no || ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, lr_no: e.target.value}})} /></div>
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">E-Way Bill No.</label><input className="w-full border p-2.5 rounded-lg text-sm uppercase" value={editModal.tripData.eway_bill || ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, eway_bill: e.target.value}})}/></div>
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">E-Way Bill Expiry Date</label><input type="date" className="w-full border p-2.5 rounded-lg text-sm bg-white text-gray-700 outline-none focus:ring-2 focus:ring-blue-100" value={editModal.tripData.eway_bill_expiry ? String(editModal.tripData.eway_bill_expiry).slice(0, 10) : ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, eway_bill_expiry: e.target.value}})}/></div>
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">Estimated Route KM</label><input type="number" className="w-full border p-2.5 rounded-lg text-sm" value={editModal.tripData.total_km || ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, total_km: e.target.value}})} /></div>
                <div className="space-y-1"><label className="text-xs font-semibold text-gray-600">Rough Freight (₹)</label><input type="number" className="w-full border p-2.5 rounded-lg text-sm" value={editModal.tripData.freight_amount || ''} onChange={e => setEditModal({isOpen: true, tripData: {...editModal.tripData, freight_amount: e.target.value}})} /></div>
            </div>
            
            <div className="p-5 border-t bg-white flex justify-between items-center">
              <button 
                type="button" 
                onClick={() => {
                  const currentTrip = editModal.tripData;
                  setEditModal({ isOpen: false, tripData: null });
                  handleOpenCompleteModal(currentTrip);
                }}
                className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-lg font-bold text-xs shadow-sm transition flex items-center gap-1.5 cursor-pointer"
              >
                <CheckSquare className="h-4 w-4" /> Complete Trip Here
              </button>

              <div className="flex gap-3">
                <button onClick={() => setEditModal({isOpen: false, tripData: null})} className="px-5 py-2.5 text-gray-600 hover:bg-gray-100 rounded-lg cursor-pointer text-xs font-semibold">Cancel</button>
                <button onClick={handleUpdateTrip} className="bg-slate-900 text-white px-6 py-2.5 rounded-lg font-bold hover:bg-slate-800 transition cursor-pointer text-xs">Save Changes</button>
              </div>
            </div>
          </div>
        </div>
      )}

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

export default Trips;