import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { useLocation, Link } from 'react-router-dom';
import { Users, Search, Plus, Phone, FileSignature, MapPin, Edit, Printer, X, Receipt, IndianRupee, AlertCircle, CheckCircle, Power } from 'lucide-react';
import { useA4Print } from '../utils/printStyles';

const API_BASE = import.meta.env.VITE_API_URL;

const isDriverActive = (driver) => {
  if (!driver) return true;
  if (driver.is_active === false) return false;
  return String(driver.status || 'Active').trim().toLowerCase() !== 'inactive';
};

const HistoryTag = ({ completed }) => (
  <span className={`px-2 py-1 rounded text-xs font-semibold whitespace-nowrap ${completed ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-700'}`}>
    {completed ? 'Completed' : 'Active'}
  </span>
);

function DriversHistory() {
  const location = useLocation();
  const [drivers, setDrivers] = useState([]);
  const [history, setHistory] = useState([]);
  const [selectedDriver, setSelectedDriver] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [editingDriver, setEditingDriver] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState(location.state?.filterExpiring ? 'ACTIVE' : 'ALL');
  const [togglingDriverId, setTogglingDriverId] = useState(null);
  
  const [filterExpiring, setFilterExpiring] = useState(location.state?.filterExpiring || false); 
  
  const [newDriver, setNewDriver] = useState({ name: '', dl_number: '', aadhaar_number: '', mobile_number: '', dl_expiry_date: '', status_note: '' });
  const [settleDates, setSettleDates] = useState({});

  // 🌟 State to hold the bulk hisaab entries for the receipt modal
  const [bulkHisaab, setBulkHisaab] = useState({});

  const receiptRef = useRef(null);
  const handlePrint = useA4Print({ contentRef: receiptRef });

  useEffect(() => { fetchDrivers(); }, []);

  // 🌟 Fetch Hisaab entries automatically when the Bulk Receipt modal opens
  useEffect(() => {
    if (showReceipt && history.length > 0) {
      const fetchAllHisaab = async () => {
        const hisaabData = {};
        await Promise.all(history.map(async (trip) => {
          try {
            const res = await axios.get(`${API_BASE}/trips/${trip.trip_id}/driver-hisaab`);
            hisaabData[trip.trip_id] = Array.isArray(res.data) ? res.data : [];
          } catch (err) {
            hisaabData[trip.trip_id] = [];
          }
        }));
        setBulkHisaab(hisaabData);
      };
      fetchAllHisaab();
    }
  }, [showReceipt, history]);

  const fetchDrivers = async () => {
    try {
      const res = await axios.get(`${API_BASE}/drivers`);
      setDrivers(Array.isArray(res.data) ? res.data : []);
    } catch (err) { setDrivers([]); }
  };

  const resetDriverForm = () => {
    setEditingDriver(null);
    setNewDriver({ name: '', dl_number: '', aadhaar_number: '', mobile_number: '', dl_expiry_date: '', status_note: '' });
  };

  const saveDriver = async () => {
    if (!newDriver.name || !newDriver.dl_number) return alert("Name and DL number are required.");
    
    const payload = { 
        name: newDriver.name.trim(), 
        dl_number: newDriver.dl_number.trim(), 
        aadhaar_number: newDriver.aadhaar_number ? newDriver.aadhaar_number.trim() : null, 
        mobile_number: newDriver.mobile_number ? newDriver.mobile_number.trim() : null, 
        dl_expiry_date: newDriver.dl_expiry_date || null,
        status_note: newDriver.status_note ? newDriver.status_note.trim() : ''
    };

    try {
      if (editingDriver) {
          await axios.put(`${API_BASE}/drivers/${editingDriver.driver_id}`, payload);
      } else {
          await axios.post(`${API_BASE}/drivers`, payload);
      }
      await fetchDrivers();
      window.dispatchEvent(new Event('jfc-drivers-updated'));
      resetDriverForm(); 
      setShowForm(false);
    } catch (err) { 
      console.error("Backend Error:", err.response?.data);
      alert(err.response?.data?.detail || "Error saving driver. Check console for details."); 
    }
  };

  const startEditingDriver = (driver, e = null) => {
    if (e) e.stopPropagation();
    setEditingDriver(driver);
    setNewDriver({
      name: driver.name || '', dl_number: driver.dl_number || '', aadhaar_number: driver.aadhaar_number || '',
      mobile_number: driver.mobile_number || '', dl_expiry_date: driver.dl_expiry_date ? String(driver.dl_expiry_date).slice(0, 10) : '',
      status_note: driver.status_note || '',
    });
    setShowForm(true);
  };

  const toggleDriverStatus = async (driver, e) => {
    if (e) e.stopPropagation();
    if (!driver?.driver_id || togglingDriverId === driver.driver_id) return;
    const currentlyActive = isDriverActive(driver);
    const nextActive = !currentlyActive;
    setTogglingDriverId(driver.driver_id);
    try {
      const res = await axios.patch(`${API_BASE}/drivers/${driver.driver_id}/status`, {
        is_active: nextActive
      });
      const updated = res.data?.driver || {
        ...driver,
        is_active: nextActive,
        status: nextActive ? 'Active' : 'Inactive'
      };
      setDrivers(prev => prev.map(item => (item.driver_id === driver.driver_id ? { ...item, ...updated } : item)));
      if (selectedDriver?.driver_id === driver.driver_id) {
        setSelectedDriver(prev => ({ ...prev, ...updated }));
      }
      window.dispatchEvent(new Event('jfc-drivers-updated'));
    } catch (err) {
      alert(err.response?.data?.detail || "Failed to update driver status.");
    } finally {
      setTogglingDriverId(null);
    }
  };

  const handleSelectDriver = async (driver) => {
    setSelectedDriver(driver);
    try {
      const res = await axios.get(`${API_BASE}/trips/by-driver/${encodeURIComponent(driver.name)}`);
      setHistory(Array.isArray(res.data) ? res.data : []);
    } catch (err) { setHistory([]); }
  };

  const handleSettleDriver = async (tripId) => {
    const paymentDate = settleDates[tripId] || new Date().toISOString().split('T')[0];
    try {
      await axios.post(`${API_BASE}/finances/settle-driver`, { trip_id: tripId, payment_date: paymentDate });
      alert("Driver payment marked as settled successfully! ✅");
      handleSelectDriver(selectedDriver); 
    } catch (err) {
      alert("Failed to settle payment.");
    }
  };

  const getExpiryStatus = (dateString) => {
      if (!dateString) return null;
      const expDate = new Date(dateString);
      const today = new Date();
      const thirtyDays = new Date();
      thirtyDays.setDate(today.getDate() + 30);

      if (expDate < today) return { label: 'Expired', color: 'bg-rose-100 text-rose-700 border-rose-200' };
      if (expDate <= thirtyDays) return { label: 'Expiring Soon', color: 'bg-amber-100 text-amber-700 border-amber-200' };
      return null;
  };

  const activeDriversCount = drivers.filter(d => isDriverActive(d)).length;
  const inactiveDriversCount = drivers.length - activeDriversCount;

  let filteredDrivers = drivers
    .filter(d => d.name?.toLowerCase().includes(searchQuery.toLowerCase()) || d.mobile_number?.includes(searchQuery));

  if (filterExpiring) {
      // License Expiry Alerts apply strictly to Active fleet drivers only
      filteredDrivers = filteredDrivers.filter(d => isDriverActive(d) && getExpiryStatus(d.dl_expiry_date) !== null);
  } else if (statusFilter === 'ACTIVE') {
      filteredDrivers = filteredDrivers.filter(d => isDriverActive(d));
  } else if (statusFilter === 'INACTIVE') {
      filteredDrivers = filteredDrivers.filter(d => !isDriverActive(d));
  }

  filteredDrivers = [...filteredDrivers].sort((a, b) => {
      const aAct = isDriverActive(a) ? 1 : 0;
      const bAct = isDriverActive(b) ? 1 : 0;
      if (aAct !== bAct) return bAct - aAct;
      return String(a.name || '').localeCompare(String(b.name || ''));
  });

  const unpaidTrips = history.filter(h => {
      const remaining = parseFloat(h.driver_remaining) || (parseFloat(h.total_km || 0) * 1.0);
      return !h.driver_paid && remaining > 0;
  });
  
  const totalDriverDue = unpaidTrips.reduce((sum, h) => {
      const remaining = parseFloat(h.driver_remaining) || (parseFloat(h.total_km || 0) * 1.0);
      return sum + remaining;
  }, 0);

  return (
    <div className="flex flex-col lg:flex-row h-[85vh] gap-6 p-6">
      
      {/* 1/3 COLUMN: Driver Directory */}
      <div className="w-full lg:w-1/3 bg-white p-6 rounded-2xl shadow-sm border flex flex-col">
        <div className="flex items-center justify-between mb-4 border-b pb-4">
          <h3 className="font-bold text-lg flex items-center gap-2"><Users className="h-5 w-5 text-gray-400"/> Directory</h3>
          <button onClick={() => { resetDriverForm(); setShowForm(!showForm); }} className="bg-blue-600 text-white px-3 py-1.5 rounded-lg text-sm font-semibold flex items-center gap-1 hover:bg-blue-700 transition cursor-pointer"><Plus className="h-4 w-4"/> Add</button>
        </div>

        <div className="flex gap-2 mb-2.5">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            <input type="text" placeholder="Search name or phone..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="w-full border rounded-lg p-2.5 pl-9 text-sm focus:ring-2 focus:ring-blue-100 outline-none" />
          </div>
          <button 
             onClick={() => {
               const next = !filterExpiring;
               setFilterExpiring(next);
               if (next) setStatusFilter('ACTIVE');
             }}
             title="Show Active fleet drivers with expired or expiring DL"
             className={`px-3 py-2 rounded-lg text-sm font-bold border transition flex items-center gap-1 cursor-pointer ${filterExpiring ? 'bg-rose-50 text-rose-700 border-rose-200 shadow-sm' : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'}`}
          >
             <AlertCircle className="h-4 w-4"/> {filterExpiring ? 'Show All' : 'Alerts'}
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5 mb-3 bg-gray-100 p-1 rounded-lg">
          {[
            { id: 'ALL', label: `All (${drivers.length})` },
            { id: 'ACTIVE', label: `Active (${activeDriversCount})` },
            { id: 'INACTIVE', label: `Inactive (${inactiveDriversCount})` },
          ].map((tab) => {
            const selected = !filterExpiring && statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => { setFilterExpiring(false); setStatusFilter(tab.id); }}
                className={`py-1.5 px-2 rounded-md text-xs font-bold transition cursor-pointer ${
                  selected ? 'bg-white text-slate-900 shadow-sm' : 'text-gray-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {showForm && (
            <div className="bg-gray-50 p-4 mb-4 rounded-xl border space-y-2">
                <input placeholder="Name *" className="w-full border p-2 rounded text-sm outline-none" value={newDriver.name} onChange={e => setNewDriver({...newDriver, name: e.target.value})} />
                <input placeholder="DL Number *" className="w-full border p-2 rounded text-sm outline-none" value={newDriver.dl_number} onChange={e => setNewDriver({...newDriver, dl_number: e.target.value})} />
                <input placeholder="Aadhaar ID" className="w-full border p-2 rounded text-sm outline-none" value={newDriver.aadhaar_number} onChange={e => setNewDriver({...newDriver, aadhaar_number: e.target.value})} />
                <input placeholder="Mobile Number" className="w-full border p-2 rounded text-sm outline-none" value={newDriver.mobile_number} onChange={e => setNewDriver({...newDriver, mobile_number: e.target.value})} />
                <input type="date" className="w-full border p-2 rounded text-sm text-gray-500 outline-none" value={newDriver.dl_expiry_date} onChange={e => setNewDriver({...newDriver, dl_expiry_date: e.target.value})} />
                <input placeholder="Status Note (e.g. On leave / Left fleet)" className="w-full border p-2 rounded text-sm outline-none" value={newDriver.status_note} onChange={e => setNewDriver({...newDriver, status_note: e.target.value})} />
                <div className="flex gap-2 pt-2">
                  <button onClick={saveDriver} className="flex-1 bg-green-600 text-white py-1.5 rounded-lg font-bold text-sm cursor-pointer">{editingDriver ? "Update" : "Save"}</button>
                  <button onClick={() => setShowForm(false)} className="bg-gray-200 text-gray-700 px-3 py-1.5 rounded-lg text-sm font-semibold cursor-pointer">Cancel</button>
                </div>
            </div>
        )}

        <div className="flex-1 overflow-y-auto pr-2 space-y-2">
          {filteredDrivers.map(d => {
            const active = isDriverActive(d);
            const expStatus = active ? getExpiryStatus(d.dl_expiry_date) : null;
            const isToggling = togglingDriverId === d.driver_id;
            return (
              <div key={d.driver_id} onClick={() => handleSelectDriver(d)} className={`cursor-pointer p-3 rounded-xl border flex items-center justify-between gap-2 transition group ${selectedDriver?.driver_id === d.driver_id ? 'bg-blue-50 border-blue-200' : active ? 'hover:bg-gray-50 border-gray-100' : 'bg-gray-50/70 hover:bg-gray-100/80 border-gray-200 opacity-80'}`}>
                <div className="flex items-center gap-3 min-w-0">
                  <div className={`h-10 w-10 rounded-full flex items-center justify-center font-bold text-sm shrink-0 ${selectedDriver?.driver_id === d.driver_id ? 'bg-blue-200 text-blue-800' : active ? 'bg-gray-100 text-gray-600' : 'bg-slate-200 text-slate-500'}`}>
                    {d.name.substring(0,2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className={`text-sm font-semibold truncate ${active ? 'text-gray-900' : 'text-gray-600'}`}>{d.name}</div>
                    <div className="text-xs text-gray-500">{d.mobile_number || 'No phone'}</div>
                    <div className="flex flex-wrap items-center gap-1 mt-1">
                      {!active && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded border font-bold uppercase tracking-wider bg-slate-100 text-slate-600 border-slate-300">
                          Inactive • Alerts Off
                        </span>
                      )}
                      {expStatus && (
                         <span className={`text-[9px] px-1.5 py-0.5 rounded border font-bold uppercase tracking-wider ${expStatus.color}`}>
                             {expStatus.label}
                         </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={isToggling}
                    onClick={(e) => toggleDriverStatus(d, e)}
                    title={active ? 'Click to mark Inactive (keeps DL, trips & balance; hides license alerts)' : 'Click to mark Active'}
                    className={`px-2 py-1 rounded-full text-[10px] font-bold border transition flex items-center gap-1 cursor-pointer ${
                      active
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-amber-50 hover:text-amber-700 hover:border-amber-300'
                        : 'bg-slate-200 text-slate-700 border-slate-300 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-300'
                    } disabled:opacity-50`}
                  >
                    <Power className="h-3 w-3" />
                    {isToggling ? '...' : (active ? 'Active' : 'Inactive')}
                  </button>
                  <button onClick={(e) => startEditingDriver(d, e)} title="Edit Driver Details" className="p-1.5 text-blue-500 hover:bg-blue-100 rounded-md cursor-pointer opacity-70 group-hover:opacity-100 transition"><Edit className="h-3.5 w-3.5"/></button>
                </div>
              </div>
            );
          })}
          {!filteredDrivers.length && <p className="text-sm text-gray-500 text-center py-4">No drivers found.</p>}
        </div>
      </div>

      {/* 2/3 COLUMN: Driver Details & Hisaab Ledger */}
      <div className="flex-1 overflow-y-auto space-y-6">
        {selectedDriver ? (
          <>
            <div className="bg-white p-6 rounded-2xl shadow-sm border flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                    <div className={`h-16 w-16 rounded-full flex items-center justify-center font-bold text-2xl ${isDriverActive(selectedDriver) ? 'bg-blue-100 text-blue-700' : 'bg-slate-200 text-slate-600'}`}>
                      {selectedDriver.name.substring(0, 2).toUpperCase()}
                    </div>
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-2xl font-bold text-gray-900">{selectedDriver.name}</h2>
                          <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${isDriverActive(selectedDriver) ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-600 border-slate-300'}`}>
                            {isDriverActive(selectedDriver) ? 'Active Fleet Driver' : 'Inactive (History Retained)'}
                          </span>
                        </div>
                        <p className="text-sm text-gray-500 mt-0.5">
                          ID: {selectedDriver.driver_id}
                          {selectedDriver.status_note ? ` • Note: ${selectedDriver.status_note}` : ''}
                        </p>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={togglingDriverId === selectedDriver.driver_id}
                    onClick={(e) => toggleDriverStatus(selectedDriver, e)}
                    className={`px-4 py-2.5 rounded-lg font-semibold text-sm transition inline-flex items-center gap-2 border cursor-pointer ${
                      isDriverActive(selectedDriver)
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-amber-50 hover:text-amber-800 hover:border-amber-300'
                        : 'bg-slate-800 text-white border-slate-800 hover:bg-emerald-600 hover:border-emerald-600'
                    } disabled:opacity-50`}
                  >
                    <Power className="h-4 w-4" />
                    {isDriverActive(selectedDriver) ? 'Mark Inactive' : 'Reactivate Driver'}
                  </button>
                  <button 
                    onClick={() => setShowReceipt(true)} 
                    className="bg-slate-900 text-white px-5 py-2.5 rounded-lg font-semibold hover:bg-slate-800 shadow-sm text-sm transition inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Receipt className="h-4 w-4"/> Bulk Hisaab Receipt
                  </button>
                </div>
            </div>

            <div className="bg-white rounded-2xl shadow-sm border-2 border-rose-200 overflow-hidden">
               <div className="bg-rose-50 p-5 flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-rose-100">
                  <div>
                     <h3 className="text-lg font-bold text-rose-900 flex items-center gap-2">
                         <AlertCircle className="h-5 w-5"/> Pending Driver Dues (Remaining Pay)
                     </h3>
                     <p className="text-xs text-rose-700 font-medium mt-0.5">Unsettled remaining balances for <strong>{selectedDriver.name}</strong></p>
                  </div>
                  <div className="bg-white px-5 py-2.5 rounded-xl border border-rose-200 shadow-sm text-right">
                     <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-0.5">Total Amount to Give Later</p>
                     <p className="text-2xl font-black text-rose-600 flex items-center gap-0.5">
                        <IndianRupee className="h-5 w-5"/> {totalDriverDue.toLocaleString('en-IN')}
                     </p>
                  </div>
               </div>

               <div className="p-5 bg-white">
                  {unpaidTrips.length > 0 ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {unpaidTrips.map(trip => {
                              const km = parseFloat(trip.total_km) || 0;
                              const driverRemaining = parseFloat(trip.driver_remaining) || (km * 1.0);
                              return (
                                <div key={trip.trip_id} className="border border-gray-200 p-4 rounded-xl shadow-sm bg-gray-50 flex flex-col justify-between space-y-3">
                                    <div>
                                       <Link to={`/trip-details/${trip.trip_id}`} className="font-bold text-blue-700 text-xs hover:underline">{trip.tracking_number}</Link>
                                       <p className="text-xs text-gray-500 mt-0.5">{trip.source_city} → {trip.destination_city}</p>
                                       <div className="flex justify-between items-center mt-2">
                                           <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">Remaining Balance:</span>
                                           <span className="font-extrabold text-base text-rose-600">₹{driverRemaining.toFixed(2)}</span>
                                       </div>
                                    </div>
                                    <div className="pt-2 border-t border-gray-200 flex items-center gap-2">
                                        <input 
                                            type="date" 
                                            className="border p-1.5 rounded text-xs bg-white text-gray-700 flex-1 font-medium"
                                            value={settleDates[trip.trip_id] || new Date().toISOString().split('T')[0]}
                                            onChange={(e) => setSettleDates({...settleDates, [trip.trip_id]: e.target.value})}
                                        />
                                        <button 
                                            onClick={() => handleSettleDriver(trip.trip_id)}
                                            className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-1.5 rounded text-xs font-bold transition shadow-sm cursor-pointer flex items-center gap-1"
                                        >
                                            <CheckCircle className="h-3.5 w-3.5"/> Done
                                        </button>
                                    </div>
                                </div>
                              );
                          })}
                      </div>
                  ) : (
                      <div className="text-center p-6 bg-emerald-50 rounded-xl border border-emerald-100">
                          <p className="text-emerald-700 font-bold text-base">All Settled! 🎉</p>
                          <p className="text-emerald-600 text-xs mt-0.5">This driver has no pending remaining dues.</p>
                      </div>
                  )}
               </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div className="bg-white p-5 rounded-2xl border shadow-sm">
                    <h4 className="font-bold text-gray-800 mb-3 text-sm flex items-center gap-1.5"><Phone className="h-4 w-4 text-gray-400" />Contact Info</h4>
                    <p className="text-sm mb-1 text-gray-500">Phone: <span className="font-medium text-gray-800">{selectedDriver.mobile_number || '-'}</span></p>
                    <p className="text-sm text-gray-500">Aadhaar: <span className="font-medium text-gray-800">{selectedDriver.aadhaar_number ? selectedDriver.aadhaar_number.replace(/\d(?=\d{4})/g, "*") : '-'}</span></p>
                </div>
                <div className="bg-white p-5 rounded-2xl border shadow-sm relative group">
                    <div className="flex justify-between items-center mb-3">
                        <h4 className="font-bold text-gray-800 text-sm flex items-center gap-1.5"><FileSignature className="h-4 w-4 text-gray-400" />License Details</h4>
                        <button onClick={() => startEditingDriver(selectedDriver)} className="text-blue-600 bg-blue-50 hover:bg-blue-100 p-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1 cursor-pointer"><Edit className="h-3 w-3"/> Edit</button>
                    </div>
                    <p className="text-sm mb-1 text-gray-500">DL No: <span className="font-medium text-gray-800">{selectedDriver.dl_number || '-'}</span></p>
                    <p className={`text-xs font-semibold mt-2 p-1.5 inline-block rounded-md border ${
                      !isDriverActive(selectedDriver)
                        ? 'text-slate-600 bg-slate-100 border-slate-200'
                        : getExpiryStatus(selectedDriver.dl_expiry_date)
                        ? getExpiryStatus(selectedDriver.dl_expiry_date).color
                        : 'text-green-700 bg-green-50 border-green-100'
                    }`}>
                      Expiry: {selectedDriver.dl_expiry_date ? new Date(selectedDriver.dl_expiry_date).toLocaleDateString() : 'Unknown'}
                      {!isDriverActive(selectedDriver) ? ' (Alert Paused)' : ''}
                    </p>
                </div>
                <div className="bg-white p-5 rounded-2xl border shadow-sm">
                    <h4 className="font-bold text-gray-800 mb-3 text-sm flex items-center gap-1.5"><MapPin className="h-4 w-4 text-gray-400" />Total Trips</h4>
                    <div className="text-3xl font-bold text-gray-900 mt-2">{history.length}</div>
                    <p className="text-xs text-gray-500 mt-1">Trips managed by driver</p>
                </div>
            </div>

            <div className="bg-white rounded-2xl shadow-sm border overflow-hidden">
                <div className="p-5 border-b bg-gray-50"><h3 className="font-bold text-gray-900">Driver Settlement (Hisaab) & Complete Trip History</h3></div>
                <div className="overflow-x-auto w-full">
                    <table className="w-full text-sm text-left whitespace-nowrap min-w-[1050px]">
                        <thead className="border-b text-gray-600 bg-white">
                            <tr>
                                <th className="p-4">Trip ID</th>
                                <th className="p-4">Vehicle & Route</th>
                                <th className="p-4 text-slate-800">Total Pay (₹4.5/km)</th>
                                <th className="p-4 text-blue-700">Advance Given (₹3.5/km)</th>
                                <th className="p-4 text-rose-700">Pending Due (₹1.0/km)</th>
                                <th className="p-4">Pay Status</th>
                                <th className="p-4 text-center">Trip Status</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {history.map((h, idx) => {
                                const km = parseFloat(h.total_km) || 0;
                                const totalPay = parseFloat(h.driver_total) || (km * 4.5);
                                const advance = parseFloat(h.driver_advance) || (km * 3.5);
                                const remaining = parseFloat(h.driver_remaining) || (km * 1.0);

                                return (
                                    <tr key={idx} className="hover:bg-gray-50">
                                        <td className="p-4 font-semibold text-blue-600">
                                            <Link to={`/trip-details/${h.trip_id}`} className="hover:underline hover:text-blue-800">
                                                {h.tracking_number}
                                            </Link>
                                        </td>
                                        <td className="p-4">
                                            <div className="font-bold text-gray-900">{h.vehicle_number}</div>
                                            <div className="text-xs text-gray-500 mt-0.5">{h.source_city} → {h.destination_city} ({km} km)</div>
                                        </td>
                                        <td className="p-4 font-bold text-slate-700">₹{totalPay.toFixed(2)}</td>
                                        <td className="p-4 font-bold text-blue-600">₹{advance.toFixed(2)}</td>
                                        <td className="p-4 font-bold text-rose-600">₹{remaining.toFixed(2)}</td>
                                        <td className="p-4">
                                            {h.driver_paid ? (
                                                <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2.5 py-1 rounded-full font-bold border border-emerald-200">Paid ({h.driver_payment_date})</span>
                                            ) : (
                                                <span className="text-[10px] bg-rose-100 text-rose-800 px-2.5 py-1 rounded-full font-bold border border-rose-200">Pending</span>
                                            )}
                                        </td>
                                        <td className="p-4 text-center"><HistoryTag completed={h.actual_delivery_date} /></td>
                                    </tr>
                                );
                            })}
                            {!history.length && <tr><td colSpan="7" className="p-8 text-center text-gray-500">No trips recorded for this driver.</td></tr>}
                        </tbody>
                    </table>
                </div>
            </div>
          </>
        ) : (
          <div className="bg-white h-full min-h-[400px] flex items-center justify-center rounded-2xl border shadow-sm text-gray-400">
             Select a driver to view profile and history.
          </div>
        )}
      </div>

      {/* 🌟 Bulk Driver Hisaab Receipt Modal */}
      {showReceipt && selectedDriver && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[95vh]">
            
            <div className="flex justify-between items-center p-5 border-b bg-gray-50">
               <h3 className="font-bold text-lg text-slate-800">Bulk Driver Settlement Receipt</h3>
               <button onClick={() => setShowReceipt(false)} className="p-2 hover:bg-gray-200 rounded-lg text-gray-500 transition cursor-pointer"><X className="h-5 w-5" /></button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 bg-gray-100 print:overflow-visible print:max-h-none print:p-0 print:bg-white">
               <div ref={receiptRef} className="print-sheet-container bg-white p-10 mx-auto shadow-sm border border-gray-200 rounded-xl print:p-0 print:border-none print:shadow-none">
                  
                  <div className="border-b-2 border-slate-900 pb-6 mb-6 flex justify-between items-end">
                      <div>
                        <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">JAIN FREIGHT CARRIERS</h1>
                        <p className="text-gray-500 mt-1 font-medium text-sm">Driver Payment Ledger</p>
                      </div>
                      <div className="text-right">
                        <h2 className="text-xl font-bold text-gray-800 uppercase">Driver Hisaab</h2>
                        <p className="text-sm font-bold text-blue-700 mt-1">{selectedDriver.name}</p>
                      </div>
                  </div>

                  <h3 className="font-bold text-sm mb-4 text-slate-800 uppercase tracking-wide border-b pb-2">Trip By Trip Hisaab Breakdown</h3>
                  
                  {history.map(trip => {
                      const km = parseFloat(trip.total_km) || 0;
                      const driverTotal = parseFloat(trip.driver_total) || (km * 4.5);
                      const driverAdvance = parseFloat(trip.driver_advance) || (km * 3.5);
                      const driverRemaining = parseFloat(trip.driver_remaining) || (km * 1.0);
                      const hisaabLogs = bulkHisaab[trip.trip_id] || [];

                      return (
                        <div key={trip.trip_id} className="mb-6 p-4 border border-gray-200 rounded-lg bg-slate-50 print:bg-transparent print:border-b print:p-2">
                            <div className="flex justify-between mb-3 text-sm border-b pb-2">
                                <span className="font-bold text-slate-800">TRK: {trip.tracking_number}</span>
                                <span className="font-semibold text-gray-600">{trip.source_city} → {trip.destination_city} ({km} km)</span>
                            </div>
                            
                            <div className="grid grid-cols-3 gap-x-8 gap-y-2 text-sm">
                                <div className="flex flex-col">
                                    <span className="text-gray-500 text-[11px] uppercase font-bold tracking-wider mb-0.5">Total Pay</span>
                                    <span className="font-black text-slate-900 text-base">₹{driverTotal.toFixed(2)}</span>
                                </div>
                                <div className="flex flex-col">
                                    <span className="text-blue-600 text-[11px] uppercase font-bold tracking-wider mb-0.5">Advance Given</span>
                                    <span className="font-black text-blue-700 text-base">₹{driverAdvance.toFixed(2)}</span>
                                </div>
                                <div className="flex flex-col">
                                    <span className="text-rose-600 text-[11px] uppercase font-bold tracking-wider mb-0.5">Pending Due</span>
                                    <span className="font-black text-rose-700 text-base">₹{driverRemaining.toFixed(2)}</span>
                                </div>
                                
                                <div className="col-span-3 bg-white border border-gray-200 print:border-none print:bg-transparent p-2 rounded mt-2 flex justify-between items-center">
                                    <span className="font-extrabold text-gray-800 text-[11px] uppercase tracking-wider">Payment Status:</span>
                                    <span className={`font-extrabold text-sm ${trip.driver_paid ? 'text-emerald-600' : 'text-rose-600'}`}>
                                        {trip.driver_paid ? `Paid on ${trip.driver_payment_date}` : `Unsettled (₹${driverRemaining.toFixed(2)} remaining)`}
                                    </span>
                                </div>
                            </div>

                            {/* 🌟 Embedded Read-Only Detailed Hisaab Log (Always rendered) */}
                            <div className="mt-4 border border-gray-200 rounded-xl overflow-hidden bg-white print:border-gray-300">
                                <table className="w-full text-left text-xs">
                                    <thead className="bg-slate-100 text-slate-700 uppercase font-bold border-b border-gray-200 print:bg-gray-50">
                                        <tr>
                                            <th className="p-2.5">Date</th>
                                            <th className="p-2.5">Category</th>
                                            <th className="p-2.5">Details (Liters / Place / Note)</th>
                                            <th className="p-2.5 text-right">Amount</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100">
                                        {hisaabLogs.map((log, idx) => (
                                            <tr key={idx} className="font-medium text-gray-700 print:text-black">
                                                <td className="p-2.5 text-gray-600">{log.date}</td>
                                                <td className="p-2.5 font-bold text-slate-800">{log.category}</td>
                                                <td className="p-2.5 text-gray-600">
                                                    {log.category === 'Diesel' ? `${log.liters || 0} Ltrs at ${log.place || 'N/A'}` : (log.reason || log.place || '-')}
                                                </td>
                                                <td className="p-2.5 text-right font-bold text-rose-600">₹{log.amount || 0}</td>
                                            </tr>
                                        ))}
                                        {hisaabLogs.length === 0 && (
                                            <tr>
                                                <td colSpan="4" className="p-4 text-center text-gray-400 italic">No driver hisaab entries recorded yet.</td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                      );
                  })}

                  {!history.length && <p className="text-center text-gray-500 py-4">No trips recorded for this driver.</p>}

                  <div className="hidden print:flex justify-between mt-20 pt-8 break-inside-avoid">
                     <div className="border-t border-gray-400 w-48 text-center pt-2 font-semibold text-sm">Driver's Signature</div>
                     <div className="border-t border-gray-400 w-48 text-center pt-2 font-semibold text-sm">Authorized Signatory</div>
                  </div>

               </div>
            </div>

            <div className="p-5 border-t bg-white flex justify-end gap-4">
               <button onClick={handlePrint} className="flex items-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 px-6 py-2.5 rounded-lg font-bold transition cursor-pointer">
                 <Printer className="h-5 w-5"/> Print Driver Hisaab
               </button>
            </div>

          </div>
        </div>
      )}
    </div>
  );
}

export default DriversHistory;
