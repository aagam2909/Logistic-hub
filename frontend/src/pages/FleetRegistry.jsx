import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { Truck, Search, PlusCircle, Trash2, Edit, X, History, Filter, FileSpreadsheet, Loader2 } from 'lucide-react';

const API_BASE = import.meta.env.VITE_API_URL;

const COMP_TYPE_OPTIONS = [
  {
    value: 'KM_4_5',
    shortTitle: 'Type 1: Car',
    label: '4.5/km • 5.5 Mileage (₹3.5 Adv + ₹1.0 Rem)',
    desc: 'Auto: ₹4.5/km, 5.5 km/L mileage, ₹0 salary',
    activeClass: 'border-blue-600 bg-blue-50/70 text-blue-900 shadow-sm'
  },
  {
    value: 'KM_22_25',
    shortTitle: 'Type 2: Truck',
    label: '22.25/km • No Mileage',
    desc: 'Auto: ₹22.25/km, No Mileage Check, ₹0 salary',
    activeClass: 'border-amber-600 bg-amber-50/70 text-amber-900 shadow-sm'
  },
  {
    value: 'SALARY',
    shortTitle: 'Type 3: Salary Based',
    label: 'Salary Based (Manual Amount)',
    desc: '₹0/km • Manual salary & optional mileage',
    activeClass: 'border-purple-600 bg-purple-50/70 text-purple-900 shadow-sm'
  },
  {
    value: 'CUSTOM',
    shortTitle: 'Custom',
    label: 'Custom / Manual',
    desc: 'Custom Per KM Rate, Mileage & Salary',
    activeClass: 'border-slate-700 bg-slate-100 text-slate-900 shadow-sm'
  }
];

function normalizeAssetCompForEdit(asset) {
  const ct = String(asset?.compensation_type || '').trim();
  if (ct === 'KM_4_5' || ct === 'KM_22_25' || ct === 'SALARY' || ct === 'CUSTOM') return ct;
  if (ct === 'Salary Based') return 'SALARY';
  const rate = parseFloat(asset?.per_km_rate || 0);
  const mile = parseFloat(asset?.mileage || 0);
  if (Math.abs(rate - 22.25) < 0.01 && mile === 0) return 'KM_22_25';
  if ((!rate && !mile) || (Math.abs(rate - 4.5) < 0.01 && (!mile || Math.abs(mile - 5.5) < 0.01))) return 'KM_4_5';
  return 'CUSTOM';
}

function getAssetCategoryBadge(asset) {
  const ct = String(asset?.compensation_type || '').trim();
  if (ct === 'KM_22_25') {
    return {
      text: 'Type 2 • ₹22.25/km',
      cls: 'bg-amber-100 text-amber-800 border border-amber-200'
    };
  }
  if (ct === 'SALARY' || ct === 'Salary Based') {
    const sal = parseFloat(asset?.fixed_salary || 0);
    return {
      text: sal > 0 ? `Type 3 • Salary ₹${sal.toLocaleString('en-IN')}/mo` : 'Type 3 • Manual Salary',
      cls: 'bg-purple-100 text-purple-800 border border-purple-200'
    };
  }
  if (ct === 'CUSTOM') {
    return {
      text: 'Custom',
      cls: 'bg-slate-100 text-slate-700 border border-slate-300'
    };
  }
  // KM_4_5 or legacy 'KM Based'
  return {
    text: 'Type 1 • ₹4.5/km',
    cls: 'bg-blue-100 text-blue-800 border border-blue-200'
  };
}

function FleetRegistry() {
  const [assets, setAssets] = useState([]);
  const [drivers, setDrivers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  
  const [showForm, setShowForm] = useState(false);
  const [editingAsset, setEditingAsset] = useState(null);
  
  const [historyModal, setHistoryModal] = useState({ isOpen: false, truckNo: '', history: [], loading: false });
  const [historyDateFilter, setHistoryDateFilter] = useState('All Time');
  const [downloadingXlsx, setDownloadingXlsx] = useState(false);
  
  const [formData, setFormData] = useState({
    vehicle_number: '',
    driver_name: '',
    compensation_type: 'KM_4_5',
    mileage: '5.5',
    per_km_rate: '4.5',
    fixed_salary: '0',
    current_status: 'Available',
    fastag_tag: ''
  });

  const fetchAssets = async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${API_BASE}/assets`);
      setAssets(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error("Error fetching assets:", err);
      setAssets([]);
    } finally {
      setLoading(false);
    }
  };

  const fetchDrivers = async () => {
    try {
      const res = await axios.get(`${API_BASE}/drivers`);
      setDrivers(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error("Error fetching drivers:", err);
      setDrivers([]);
    }
  };

  useEffect(() => {
    fetchAssets();
    fetchDrivers();
  }, []);

  const resetTruckForm = () => {
    setEditingAsset(null);
    setShowForm(false);
    setFormData({ vehicle_number: '', driver_name: '', compensation_type: 'KM_4_5', mileage: '5.5', per_km_rate: '4.5', fixed_salary: '0', current_status: 'Available', fastag_tag: '' });
  };

  const handleCompTypeChange = (newType) => {
    if (newType === 'KM_4_5') {
      setFormData(prev => ({ ...prev, compensation_type: 'KM_4_5', per_km_rate: '4.5', mileage: '5.5', fixed_salary: '0' }));
    } else if (newType === 'KM_22_25') {
      setFormData(prev => ({ ...prev, compensation_type: 'KM_22_25', per_km_rate: '22.25', mileage: '0', fixed_salary: '0' }));
    } else if (newType === 'SALARY') {
      setFormData(prev => ({
        ...prev,
        compensation_type: 'SALARY',
        per_km_rate: '0',
        mileage: prev.compensation_type === 'KM_4_5' ? '0' : (prev.mileage || '0'),
        fixed_salary: prev.fixed_salary === '0' ? '' : (prev.fixed_salary ?? '')
      }));
    } else {
      setFormData(prev => ({ ...prev, compensation_type: 'CUSTOM' }));
    }
  };

  const handleSaveTruck = async () => {
    if (!formData.vehicle_number || !formData.driver_name) {
      alert("Please fill in Vehicle Number and Driver Name!");
      return;
    }

    const ct = formData.compensation_type;
    const finalRate = ct === 'KM_4_5' ? 4.5 : ct === 'KM_22_25' ? 22.25 : ct === 'SALARY' ? 0 : (Number(formData.per_km_rate) || 0);
    const finalMileage = ct === 'KM_4_5' ? 5.5 : ct === 'KM_22_25' ? 0 : (Number(formData.mileage) || 0);
    const finalSalary = (ct === 'KM_4_5' || ct === 'KM_22_25') ? 0 : (Number(formData.fixed_salary) || 0);

    try {
      if (editingAsset) {
        await axios.put(`${API_BASE}/assets/${encodeURIComponent(editingAsset.vehicle_number)}`, {
          driver_name: formData.driver_name,
          compensation_type: ct,
          mileage: finalMileage,
          per_km_rate: finalRate,
          fixed_salary: finalSalary,
          current_status: formData.current_status,
          fastag_tag: formData.fastag_tag || '',
        });
        alert("Truck updated successfully!");
      } else {
        const data = new FormData();
        data.append("vehicle_number", formData.vehicle_number);
        data.append("driver_name", formData.driver_name);
        data.append("compensation_type", ct);
        data.append("mileage", finalMileage);
        data.append("per_km_rate", finalRate);
        data.append("fixed_salary", finalSalary);
        data.append("fastag_tag", formData.fastag_tag || '');
        await axios.post(`${API_BASE}/assets`, data);
        alert("Truck added successfully!");
      }
      resetTruckForm();
      await fetchAssets();
    } catch (err) {
      console.error("Error saving truck:", err.response?.data ?? err.message);
      alert(err.response?.data?.detail || "Unable to save truck. Ensure Vehicle Number is unique.");
    }
  };

  const startEditingAsset = (asset) => {
    setEditingAsset(asset);
    const mappedType = normalizeAssetCompForEdit(asset);
    setFormData({
      vehicle_number: asset.vehicle_number || '',
      driver_name: asset.driver_name || '',
      compensation_type: mappedType,
      mileage: mappedType === 'KM_4_5' ? '5.5' : mappedType === 'KM_22_25' ? '0' : String(asset.mileage ?? '0'),
      per_km_rate: mappedType === 'KM_4_5' ? '4.5' : mappedType === 'KM_22_25' ? '22.25' : mappedType === 'SALARY' ? '0' : String(asset.per_km_rate ?? ''),
      fixed_salary: (mappedType === 'KM_4_5' || mappedType === 'KM_22_25') ? '0' : String(asset.fixed_salary ?? ''),
      current_status: asset.current_status || 'Available',
      fastag_tag: asset.fastag_tag || '',
    });
    setShowForm(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openTruckHistory = async (vehicleNumber) => {
    setHistoryDateFilter('All Time');
    setHistoryModal({ isOpen: true, truckNo: vehicleNumber, history: [], loading: true });
    try {
      const res = await axios.get(`${API_BASE}/trips/truck/${encodeURIComponent(vehicleNumber)}`);
      setHistoryModal({ isOpen: true, truckNo: vehicleNumber, history: Array.isArray(res.data) ? res.data : [], loading: false });
    } catch (err) {
      console.error("Error fetching truck history:", err);
      setHistoryModal({ isOpen: true, truckNo: vehicleNumber, history: [], loading: false });
      alert(err.response?.data?.detail || "Unable to load truck history.");
    }
  };

  const handleDownloadVehicleXlsx = async (truckNo) => {
    if (!truckNo || downloadingXlsx) return;
    setDownloadingXlsx(true);
    try {
      const res = await axios.get(`${API_BASE}/export/vehicle-ledger-xlsx`, {
        params: { vehicle_no: truckNo },
        responseType: 'blob'
      });
      const cd = res.headers?.['content-disposition'] || '';
      const fnameMatch = cd.match(/filename="?([^"]+)"?/i);
      const cleanTag = String(truckNo).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const filename = fnameMatch?.[1] || `Vehicle_Freight_Ledger_${cleanTag}.xlsx`;

      const blob = new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      let errMsg = err.message;
      if (err.response?.data instanceof Blob) {
        try {
          const parsedErr = JSON.parse(await err.response.data.text());
          if (parsedErr?.detail) errMsg = parsedErr.detail;
        } catch (parseErr) {
          console.error('Failed to parse error blob:', parseErr);
        }
      } else if (err.response?.data?.detail) {
        errMsg = err.response.data.detail;
      }
      alert("Failed to download Excel: " + errMsg);
    } finally {
      setDownloadingXlsx(false);
    }
  };

  const handleDelete = async (vehicleNumber) => {
    if (!window.confirm(`Are you sure you want to archive ${vehicleNumber}?`)) return;

    try {
      await axios.delete(`${API_BASE}/assets/${encodeURIComponent(vehicleNumber)}`);
      fetchAssets();
    } catch (err) {
      console.error("Error deleting:", err);
      alert(err.response?.data?.detail || "Cannot delete: vehicle is in use.");
    }
  };

  const filteredAssets = assets.filter(asset => 
      (asset.vehicle_number || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (asset.driver_name || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (asset.current_status || '').toLowerCase().includes(searchTerm.toLowerCase())
  );

  // Helper for filtering history by date
  const getFilteredHistory = () => {
    if (historyDateFilter === 'All Time') return historyModal.history;
    
    const now = new Date();
    const filterMap = {
        'This Week': new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
        'This Month': new Date(now.getFullYear(), now.getMonth() - 1, now.getDate()),
        'This Year': new Date(now.getFullYear() - 1, now.getMonth(), now.getDate())
    };
    
    const cutoffDate = filterMap[historyDateFilter];
    return historyModal.history.filter(trip => new Date(trip.trip_start_date) >= cutoffDate);
  };

  const filteredHistory = getFilteredHistory();

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      
      {/* HEADER SECTION */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white p-6 rounded-2xl shadow-sm border border-gray-200">
        <div>
            <h2 className="text-3xl font-bold text-slate-800 flex items-center gap-2">
                <Truck className="h-8 w-8 text-blue-600"/> Fleet Registry
            </h2>
            <p className="text-sm text-gray-500 mt-1">Manage active trucks, driver compensation models, and mileage.</p>
        </div>
        
        <div className="flex flex-col sm:flex-row items-center gap-4 w-full md:w-auto">
            <div className="relative w-full md:w-72">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                    type="text" 
                    placeholder="Search truck, driver, or status..." 
                    value={searchTerm} 
                    onChange={e => setSearchTerm(e.target.value)} 
                    className="w-full border border-gray-200 rounded-lg p-2.5 pl-9 text-sm focus:ring-2 focus:ring-slate-100 outline-none" 
                />
            </div>

            <button 
                onClick={() => { resetTruckForm(); setShowForm(!showForm); }} 
                className="w-full sm:w-auto bg-slate-900 text-white px-5 py-2.5 rounded-lg font-bold hover:bg-slate-800 transition shadow-sm flex justify-center items-center gap-2 whitespace-nowrap cursor-pointer"
            >
                <PlusCircle className="h-5 w-5"/> {showForm && !editingAsset ? 'Cancel' : 'Add Truck'}
            </button>
        </div>
      </div>

      {/* ADD / EDIT FORM */}
      {showForm && (
          <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 space-y-4 animate-in fade-in slide-in-from-top-4 duration-300">
              <div className="flex items-center justify-between border-b pb-3">
                  <h3 className="font-bold text-base text-slate-800">
                      {editingAsset ? `Edit Vehicle Profile: ${editingAsset.vehicle_number}` : 'Register New Vehicle'}
                  </h3>
                  <button type="button" onClick={resetTruckForm} className="text-xs font-semibold text-gray-500 hover:text-gray-700 flex items-center gap-1 cursor-pointer">
                      <X className="h-4 w-4" /> Close
                  </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                  <div>
                      <label className="block text-xs font-bold text-gray-600 mb-1">Vehicle Number *</label>
                      <input 
                        className="w-full border p-2.5 rounded-lg text-sm bg-gray-50 outline-none focus:ring-2 focus:ring-slate-100 uppercase disabled:opacity-60" 
                        placeholder="e.g., RJ14GB1234" 
                        value={formData.vehicle_number} 
                        disabled={Boolean(editingAsset)}
                        onChange={e => setFormData({...formData, vehicle_number: e.target.value})} 
                      />
                  </div>
                  
                  <div>
                      <label className="block text-xs font-bold text-gray-600 mb-1">Assigned Driver *</label>
                      <input 
                        className="w-full border p-2.5 rounded-lg text-sm bg-gray-50 outline-none focus:ring-2 focus:ring-slate-100" 
                        list="driver-names" 
                        placeholder="Select or type driver name" 
                        value={formData.driver_name} 
                        onChange={e => setFormData({...formData, driver_name: e.target.value})} 
                      />
                      <datalist id="driver-names">
                        {drivers
                          .filter(d => d?.is_active !== false && String(d?.status || 'Active').trim().toLowerCase() !== 'inactive')
                          .map(driver => <option key={driver.driver_id} value={driver.name} />)}
                      </datalist>
                  </div>

                  <div>
                      <label className="block text-xs font-bold text-gray-600 mb-1">Current Status</label>
                      <input 
                        className="w-full border p-2.5 rounded-lg text-sm bg-gray-50 outline-none focus:ring-2 focus:ring-slate-100" 
                        list="asset-statuses" 
                        placeholder="Current Status" 
                        value={formData.current_status} 
                        onChange={e => setFormData({...formData, current_status: e.target.value})} 
                      />
                      <datalist id="asset-statuses">
                        <option value="Available" />
                        <option value="In-Transit" />
                        <option value="Maintenance" />
                      </datalist>
                  </div>

                  <div>
                      <label className="block text-xs font-bold text-gray-600 mb-1">FASTag Pool Tag</label>
                      <select
                        className="w-full border p-2.5 rounded-lg text-sm bg-gray-50 outline-none focus:ring-2 focus:ring-slate-100 font-semibold text-slate-700"
                        value={formData.fastag_tag}
                        onChange={e => setFormData({...formData, fastag_tag: e.target.value})}
                      >
                        <option value="">Not Set</option>
                        <option value="A">A (Pool A)</option>
                        <option value="ID">ID (IDFC)</option>
                      </select>
                  </div>
              </div>

              {/* 4 VEHICLE CATEGORY PRESET OPTIONS */}
              <div>
                  <label className="block text-xs font-bold text-gray-600 uppercase tracking-wider mb-2">
                      Vehicle Running Sheet Preset / Compensation Model
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {COMP_TYPE_OPTIONS.map((opt) => {
                          const isSelected = formData.compensation_type === opt.value;
                          return (
                              <label
                                key={opt.value}
                                className={`flex flex-col p-3 rounded-xl border-2 cursor-pointer transition ${
                                  isSelected ? opt.activeClass : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                                }`}
                              >
                                  <div className="flex items-center gap-2 mb-1">
                                      <input
                                        type="radio"
                                        name="fleetCompType"
                                        value={opt.value}
                                        checked={isSelected}
                                        onChange={() => handleCompTypeChange(opt.value)}
                                        className="cursor-pointer"
                                      />
                                      <span className="font-bold text-xs">{opt.label}</span>
                                  </div>
                                  <span className="text-[11px] opacity-80 pl-5">{opt.desc}</span>
                              </label>
                          );
                      })}
                  </div>
              </div>

              {/* CONDITIONAL / LOCKED FIELDS BASED ON SELECTION */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end bg-slate-50 border border-slate-200 rounded-xl p-4">
                  {formData.compensation_type === 'KM_4_5' && (
                      <>
                          <div>
                              <label className="block text-[11px] font-bold text-blue-800 mb-1">Per KM Rate (Preset)</label>
                              <input className="w-full border border-blue-200 p-2.5 rounded-lg text-sm bg-blue-50/70 font-bold text-blue-900" value="₹4.5 / km" disabled />
                          </div>
                          <div>
                              <label className="block text-[11px] font-bold text-blue-800 mb-1">Mileage Benchmark (Preset)</label>
                              <input className="w-full border border-blue-200 p-2.5 rounded-lg text-sm bg-blue-50/70 font-bold text-blue-900" value="5.5 km/L" disabled />
                          </div>
                          <div>
                              <span className="inline-block text-xs font-bold text-blue-700 bg-blue-100 border border-blue-200 px-3 py-2 rounded-lg">
                                  Split: ₹3.5 Adv + ₹1.0 Rem
                              </span>
                          </div>
                      </>
                  )}

                  {formData.compensation_type === 'KM_22_25' && (
                      <>
                          <div>
                              <label className="block text-[11px] font-bold text-amber-800 mb-1">Per KM Rate (Preset)</label>
                              <input className="w-full border border-amber-200 p-2.5 rounded-lg text-sm bg-amber-50/70 font-bold text-amber-900" value="₹22.25 / km" disabled />
                          </div>
                          <div className="md:col-span-2">
                              <span className="inline-block text-xs font-bold text-amber-800 bg-amber-100 border border-amber-200 px-3 py-2 rounded-lg">
                                  No Mileage Check (Mileage Disabled)
                              </span>
                          </div>
                      </>
                  )}

                  {formData.compensation_type === 'SALARY' && (
                      <>
                          <div>
                              <label className="block text-[11px] font-bold text-purple-800 mb-1">Manual Monthly Salary (₹)</label>
                              <input 
                                className="w-full border border-purple-300 p-2.5 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-purple-200 font-bold text-purple-900" 
                                type="number" 
                                placeholder="Optional (e.g., 18000 or leave 0)" 
                                value={formData.fixed_salary} 
                                onChange={e => setFormData({...formData, fixed_salary: e.target.value})} 
                              />
                          </div>
                          <div>
                              <label className="block text-[11px] font-bold text-purple-800 mb-1">Optional Mileage (km/L)</label>
                              <input 
                                className="w-full border border-purple-200 p-2.5 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-purple-200" 
                                type="number" 
                                step="0.05"
                                placeholder="Optional (e.g., 4.75 or 0)" 
                                value={formData.mileage} 
                                onChange={e => setFormData({...formData, mileage: e.target.value})} 
                              />
                          </div>
                          <div>
                              <span className="inline-block text-[11px] font-semibold text-purple-700 bg-purple-100 border border-purple-200 px-3 py-2 rounded-lg">
                                  Salary can also be entered in Running Sheet
                              </span>
                          </div>
                      </>
                  )}

                  {formData.compensation_type === 'CUSTOM' && (
                      <>
                          <div>
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">Per KM Rate (₹)</label>
                              <input 
                                className="w-full border border-gray-300 p-2.5 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-slate-200" 
                                type="number" 
                                step="0.05"
                                placeholder="Rate / KM (₹)" 
                                value={formData.per_km_rate} 
                                onChange={e => setFormData({...formData, per_km_rate: e.target.value})} 
                              />
                          </div>
                          <div>
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">Mileage (km/L)</label>
                              <input 
                                className="w-full border border-gray-300 p-2.5 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-slate-200" 
                                type="number" 
                                step="0.05"
                                placeholder="Mileage (e.g., 5.5)" 
                                value={formData.mileage} 
                                onChange={e => setFormData({...formData, mileage: e.target.value})} 
                              />
                          </div>
                          <div>
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">Fixed Salary (₹)</label>
                              <input 
                                className="w-full border border-gray-300 p-2.5 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-slate-200" 
                                type="number" 
                                placeholder="Fixed Salary (₹)" 
                                value={formData.fixed_salary} 
                                onChange={e => setFormData({...formData, fixed_salary: e.target.value})} 
                              />
                          </div>
                      </>
                  )}

                  <div className="flex gap-2 md:col-start-4">
                      <button onClick={handleSaveTruck} className="flex-1 bg-blue-600 text-white rounded-lg font-bold shadow-sm hover:bg-blue-700 transition cursor-pointer py-2.5 px-4 text-sm">
                          {editingAsset ? 'Update Truck' : 'Save Truck'}
                      </button>
                      <button type="button" onClick={resetTruckForm} className="px-4 border border-gray-300 bg-white rounded-lg font-bold text-gray-600 hover:bg-gray-100 transition cursor-pointer text-sm">
                          Cancel
                      </button>
                  </div>
              </div>
          </div>
      )}

      {/* FLEET TABLE WRAPPER FOR HORIZONTAL SCROLLING */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-x-auto">
        {loading ? (
          <p className="p-10 text-center text-gray-500 font-medium">Loading Fleet Data...</p>
        ) : (
          <table className="w-full text-sm text-left whitespace-nowrap min-w-[1000px]">
            <thead className="bg-gray-50 border-b text-gray-600 font-semibold">
              <tr>
                <th className="p-4">Vehicle Number</th>
                <th className="p-4">Assigned Driver</th>
                <th className="p-4">Running Sheet Category</th>
                <th className="p-4">Mileage</th>
                <th className="p-4">Rate / Salary</th>
                <th className="p-4">Status</th>
                <th className="p-4 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filteredAssets.map(asset => {
                const badge = getAssetCategoryBadge(asset);
                const ct = String(asset.compensation_type || '').trim();
                const isSalary = ct === 'SALARY' || ct === 'Salary Based';
                const isNoMileage = ct === 'KM_22_25';
                const displayRate = ct === 'KM_4_5' || ct === 'KM Based' || !ct ? (asset.per_km_rate || 4.5) : ct === 'KM_22_25' ? 22.25 : (asset.per_km_rate || 0);
                return (
                <tr key={asset.vehicle_number} className="hover:bg-gray-50 transition group">
                  <td className="p-4">
                      {/* Clickable Hyperlink for Truck Number */}
                      <button 
                        onClick={() => openTruckHistory(asset.vehicle_number)} 
                        className="font-black text-blue-700 hover:text-blue-900 hover:underline transition cursor-pointer bg-blue-50 px-3 py-1.5 rounded-lg border border-blue-100 text-base"
                      >
                         {asset.vehicle_number}
                      </button>
                      {asset.fastag_tag && (
                        <span className="ml-2 text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                          TAG: {asset.fastag_tag}
                        </span>
                      )}
                  </td>
                  <td className="p-4 text-gray-700 font-medium uppercase">{asset.driver_name || <span className="text-gray-400 italic normal-case">Unassigned</span>}</td>
                  <td className="p-4">
                    <span className={`px-2.5 py-1 rounded-md text-xs font-bold ${badge.cls}`}>
                      {badge.text}
                    </span>
                  </td>
                  <td className="p-4 font-semibold text-gray-700">
                    {isNoMileage ? (
                      <span className="text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">No Mileage Check</span>
                    ) : asset.mileage ? `${asset.mileage} km/l` : '-'}
                  </td>
                  <td className="p-4 font-bold text-emerald-600">
                    {isSalary
                      ? (parseFloat(asset.fixed_salary || 0) > 0 ? `₹${Number(asset.fixed_salary).toLocaleString('en-IN')} / mo` : 'Manual in Sheet')
                      : `₹${displayRate} / km`}
                  </td>
                  <td className="p-4">
                    <span className={`px-3 py-1 rounded-full text-xs font-semibold ${asset.current_status === 'Available' ? 'bg-green-100 text-green-700' : asset.current_status === 'In-Transit' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-700'}`}>
                        {asset.current_status}
                    </span>
                  </td>
                  <td className="p-4">
                    <div className="flex items-center justify-center gap-2">
                        <button onClick={() => openTruckHistory(asset.vehicle_number)} className="bg-slate-100 text-slate-700 px-3 py-1.5 rounded-lg font-semibold hover:bg-slate-200 shadow-sm text-xs transition flex items-center gap-1 cursor-pointer">
                            <History className="h-3 w-3"/> History
                        </button>
                        <button onClick={() => startEditingAsset(asset)} className="p-1.5 text-blue-600 hover:bg-blue-50 rounded transition cursor-pointer">
                            <Edit className="h-4 w-4"/>
                        </button>
                        {asset.current_status !== 'Archived' && (
                            <button onClick={() => handleDelete(asset.vehicle_number)} className="p-1.5 text-rose-500 hover:bg-rose-50 rounded transition cursor-pointer">
                                <Trash2 className="h-4 w-4"/>
                            </button>
                        )}
                    </div>
                  </td>
                </tr>
                );
              })}
              {!filteredAssets.length && (
                <tr>
                  <td className="p-10 text-center text-gray-500" colSpan="7">No trucks found matching your search.</td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* TRUCK HISTORY MODAL */}
      {historyModal.isOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-4xl rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-in fade-in zoom-in-95">
            
            <div className="flex justify-between items-center p-6 border-b bg-gray-50">
               <div>
                  <h3 className="font-extrabold text-2xl text-slate-800 flex items-center gap-2">
                     <Truck className="h-6 w-6 text-blue-600"/> {historyModal.truckNo}
                  </h3>
                  <p className="text-sm text-gray-500 font-medium mt-1">Vehicle Performance & Trip Ledger</p>
               </div>
               <button onClick={() => setHistoryModal({isOpen: false, truckNo: '', history: [], loading: false})} className="p-2 hover:bg-gray-200 rounded-lg text-gray-500 transition cursor-pointer"><X className="h-6 w-6"/></button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 bg-white space-y-6">
               
               {/* HISTORY TABLE HEADER WITH FILTER */}
               <div className="flex flex-wrap justify-between items-center gap-3 border-b pb-3">
                   <h4 className="font-bold text-lg text-slate-800">Complete Route Ledger</h4>
                   
                   <div className="flex items-center gap-2">
                       <button
                          type="button"
                          onClick={() => handleDownloadVehicleXlsx(historyModal.truckNo)}
                          disabled={downloadingXlsx}
                          className="bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-400 text-white px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-sm transition cursor-pointer"
                       >
                          {downloadingXlsx ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="h-3.5 w-3.5" />}
                          {downloadingXlsx ? 'Exporting...' : 'Download Excel (.xlsx)'}
                       </button>
                       <div className="flex items-center gap-2 bg-gray-50 border border-gray-200 rounded-lg px-3 py-1.5">
                           <Filter className="h-4 w-4 text-gray-500" />
                           <select 
                              value={historyDateFilter} 
                              onChange={(e) => setHistoryDateFilter(e.target.value)}
                              className="bg-transparent text-sm focus:outline-none text-slate-700 font-semibold cursor-pointer outline-none"
                           >
                              <option value="All Time">All Time</option>
                              <option value="This Week">This Week</option>
                              <option value="This Month">This Month</option>
                              <option value="This Year">This Year</option>
                           </select>
                       </div>
                   </div>
               </div>

               {/* HISTORY TABLE */}
               <div className="overflow-x-auto border border-gray-200 rounded-xl">
                 {historyModal.loading ? (
                    <p className="p-8 text-center text-gray-500 text-sm font-medium">Loading ledger...</p>
                 ) : (
                    <table className="w-full text-left text-sm whitespace-nowrap min-w-[700px]">
                       <thead className="bg-gray-50 border-b text-gray-600 font-semibold">
                          <tr>
                             <th className="p-4">Tracking No.</th>
                             <th className="p-4">Launch Date</th>
                             <th className="p-4">Route</th>
                             <th className="p-4">Party</th>
                             <th className="p-4">Status</th>
                          </tr>
                       </thead>
                       <tbody className="divide-y divide-gray-100">
                          {filteredHistory.map(trip => (
                              <tr key={trip.trip_id} className="hover:bg-gray-50">
                                 <td className="p-4 font-bold text-slate-700">
                                     <Link to={`/trip-details/${trip.trip_id}`} className="text-blue-600 hover:text-blue-800 hover:underline">{trip.tracking_number}</Link>
                                 </td>
                                 <td className="p-4 text-gray-600 font-medium">{trip.trip_start_date}</td>
                                 <td className="p-4 text-gray-800 font-semibold">{trip.source_city} → {trip.destination_city}</td>
                                 <td className="p-4 text-gray-600">{trip.party_name || '-'}</td>
                                 <td className="p-4">
                                     {trip.actual_delivery_date 
                                         ? <span className="bg-emerald-100 text-emerald-700 px-2.5 py-1 rounded-md text-xs font-bold">Delivered</span>
                                         : <span className="bg-amber-100 text-amber-700 px-2.5 py-1 rounded-md text-xs font-bold">In-Transit</span>}
                                 </td>
                              </tr>
                          ))}
                          {!filteredHistory.length && (
                              <tr>
                                <td colSpan="5" className="p-10 text-center text-gray-500">
                                   No trips found for the selected time period.
                                </td>
                              </tr>
                          )}
                       </tbody>
                    </table>
                 )}
               </div>

            </div>
          </div>
        </div>
      )}

    </div>
  );
}

export default FleetRegistry;