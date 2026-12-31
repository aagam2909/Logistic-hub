import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { 
  Truck, Users, MapPin, Receipt, ArrowRight, Loader2, AlertCircle, 
  X, Download, FileSpreadsheet, FileText, BriefcaseBusiness, Settings2, 
  Table, Navigation, CheckCircle2, Compass, ArrowLeft, Printer, Eye, Calculator,
  Calendar, Wallet, Banknote, Scale, ChevronDown, UploadCloud
} from 'lucide-react';
import ActivityLog from '../utils/ActivityLog';
import { useA4Print } from '../utils/printStyles';

const API_BASE = import.meta.env.VITE_API_URL;

function formatDate(dateStr) {
  if (!dateStr) return '-';
  const s = String(dateStr).slice(0, 10);
  const parts = s.split('-');
  if (parts.length === 3) {
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  return s;
}

function formatDateShort(dateStr) {
  if (!dateStr) return '-';
  const s = String(dateStr).slice(0, 10);
  const parts = s.split('-');
  if (parts.length === 3) {
    const yr = parts[0].slice(-2);
    return `${parts[2]}/${parts[1]}/${yr}`;
  }
  return s;
}

/**
 * Shared 4-case E-Way Bill / Expiry formatter (zero UTC shift):
 * 1. Both eway_bill & expiry -> "{eway_bill} ({DD/MM/YYYY})"
 * 2. Only expiry -> "DD/MM/YYYY"
 * 3. Only eway_bill -> "{eway_bill}"
 * 4. Neither / null-like -> ""
 */
function formatEwayBillAndExpiry(ewayBill, ewayExpiry) {
  const cleanStr = (v) => {
    const s = String(v ?? '').trim();
    return (!s || ['none', 'null', 'nan', '-'].includes(s.toLowerCase())) ? '' : s;
  };
  const eb = cleanStr(ewayBill);
  const expRaw = cleanStr(ewayExpiry);
  let expDmy = '';
  if (expRaw) {
    const head = expRaw.slice(0, 10);
    const isoMatch = head.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const dmyMatch = head.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
    if (isoMatch) expDmy = `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
    else if (dmyMatch) expDmy = `${dmyMatch[1]}/${dmyMatch[2]}/${dmyMatch[3]}`;
  }
  if (eb && expDmy) return `${eb} (${expDmy})`;
  if (!eb && expDmy) return expDmy;
  if (eb) return eb;
  return '';
}

const STATEMENT_FILE_REGEX = /\.(xlsx|xls|csv|zip)$/i;

function isSupportedStatementFile(file) {
  return STATEMENT_FILE_REGEX.test(String(file?.name || '').trim());
}

function getStatementFileKey(file) {
  return `${file.name}__${file.size}__${file.lastModified}`;
}

function formatStatementFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n === 0) return '0.0 KB';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(0.1, n / 1024).toFixed(1)} KB`;
}

function formatInrAmount(val) {
  const num = Number(val) || 0;
  return num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatOverwrittenDetail(item) {
  if (typeof item === 'string') return item;
  if (item && typeof item === 'object') {
    if (item.message || item.detail || item.details || item.summary) {
      return String(item.message || item.detail || item.details || item.summary);
    }
    const parts = [
      item.vehicle || item.vehicle_number,
      item.date,
      item.category || item.type,
      item.amount !== undefined && item.amount !== null && item.amount !== ''
        ? `₹${formatInrAmount(item.amount)}`
        : null,
      item.old_trip_id || item.from_trip_id
        ? `Trip #${item.old_trip_id || item.from_trip_id} → #${item.new_trip_id || item.to_trip_id || '?'}`
        : item.trip_id
        ? `Trip #${item.trip_id}`
        : null,
      item.place || item.plaza || item.pump || item.reason || item.note
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' • ') : JSON.stringify(item);
  }
  return String(item ?? '');
}

function formatUnmatchedVehicleLine(vehicleKey, stats) {
  if (stats && typeof stats === 'object') {
    const count = stats.count ?? stats.rows ?? stats.row_count ?? 0;
    const totalVal =
      stats.total ??
      stats.total_amount ??
      stats.amount ??
      stats.total_rs ??
      stats.sum ??
      0;
    const rowLabel = Number(count) === 1 ? 'row' : 'rows';
    return `${vehicleKey}: ${count} ${rowLabel}, ₹${formatInrAmount(totalVal)}`;
  }
  if (typeof stats === 'number') {
    const rowLabel = stats === 1 ? 'row' : 'rows';
    return `${vehicleKey}: ${stats} ${rowLabel}`;
  }
  return `${vehicleKey}: ${String(stats ?? '')}`;
}

function getUnmatchedVehicleLines(unmatchedVehicles) {
  if (Array.isArray(unmatchedVehicles)) {
    return unmatchedVehicles.map((item, idx) =>
      typeof item === 'object' && item !== null
        ? formatUnmatchedVehicleLine(item.vehicle || item.vehicle_number || `Vehicle ${idx + 1}`, item)
        : String(item)
    );
  }
  if (unmatchedVehicles && typeof unmatchedVehicles === 'object') {
    return Object.entries(unmatchedVehicles).map(([vehKey, stats]) =>
      formatUnmatchedVehicleLine(vehKey, stats)
    );
  }
  return [];
}

// --- 4-OPTION STATEMENT RECONCILER MODAL ---
function MultiOptionReconcileModal({ isOpen, onClose, onSyncComplete }) {
  const [statementType, setStatementType] = useState('DIESEL');
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState(null);
  const [showOverwrittenDetails, setShowOverwrittenDetails] = useState(true);
  const [isDragOver, setIsDragOver] = useState(false);
  const [fileError, setFileError] = useState('');
  const fileInputRef = useRef(null);

  if (!isOpen) return null;

  const handleClose = () => {
    setFiles([]);
    setFileError('');
    setResult(null);
    setShowOverwrittenDetails(true);
    setIsDragOver(false);
    onClose();
  };

  const addIncomingFiles = (incomingList) => {
    if (uploading) return;
    const incoming = Array.from(incomingList || []);
    if (incoming.length === 0) return;

    const accepted = [];
    const rejectedNames = [];
    for (const file of incoming) {
      if (isSupportedStatementFile(file)) {
        accepted.push(file);
      } else {
        rejectedNames.push(file.name || 'Unnamed file');
      }
    }

    if (rejectedNames.length > 0) {
      setFileError(`Unsupported file(s) skipped (only .xlsx, .xls, .csv, .zip allowed): ${rejectedNames.join(', ')}`);
    } else {
      setFileError('');
    }

    if (accepted.length > 0) {
      setFiles((prev) => {
        const seen = new Set(prev.map(getStatementFileKey));
        const next = [...prev];
        for (const file of accepted) {
          const key = getStatementFileKey(file);
          if (!seen.has(key)) {
            seen.add(key);
            next.push(file);
          }
        }
        return next;
      });
      setResult(null);
    }
  };

  const handleRemoveFile = (keyToRemove) => {
    if (uploading) return;
    setFiles((prev) => prev.filter((f) => getStatementFileKey(f) !== keyToRemove));
  };

  const handleUpload = async () => {
    if (files.length === 0) return alert("Please select an Excel, CSV, or ZIP file to upload.");
    setUploading(true);
    setResult(null);
    setFileError('');

    const formData = new FormData();
    formData.append("statement_type", statementType);
    files.forEach((f) => formData.append("files", f));

    try {
      const res = await axios.post(`${API_BASE}/reconcile/upload-statements`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setResult(res.data.summary);
      setShowOverwrittenDetails(true);
      setFiles([]);
      setFileError('');
      if (onSyncComplete) onSyncComplete();
    } catch (err) {
      alert(err.response?.data?.detail || "Upload failed. Check backend console.");
    } finally {
      setUploading(false);
    }
  };

  const getStatementInfo = () => {
    switch (statementType) {
      case 'DIESEL':
        return {
          title: "Diesel Fuel Statements",
          desc: "Upload HPCL DriveTrack Plus or BPCL Sales Transaction Excel. Auto-extracts fuel pump name, liters, and transaction amount.",
          hint: "Accepts: .xlsx, .xls, .zip"
        };
      case 'FASTAG':
        return {
          title: "FASTag Toll Statements",
          desc: "Upload NETC Toll Plaza Summary CSV, IDFC FASTag CSV/Excel, or ICICI Online Statement XLS.",
          hint: "Accepts: .csv, .xls, .xlsx, .zip"
        };
      case 'OMNI':
        return {
          title: "Omni Card Statements",
          desc: "Upload OMNI CARD ADV. Excel. Auto-detects 4-digit truck numbers, expense categories (fooding, repairs, driver salary), and employee cards.",
          hint: "Accepts: .xlsx, .zip (TrxnNotes, MakerName, Amount)"
        };
      case 'IFLEET':
        return {
          title: "I-Fleet Prepaid Wallet",
          desc: "Upload I FLEET P Excel. Tracks wallet loads added by Rohit Jain onto employee cards and refund/return withdrawals.",
          hint: "Accepts: .xlsx, .zip (Add Money, Withdraw Balance)"
        };
      default:
        return { title: "", desc: "", hint: "" };
    }
  };

  const currentInfo = getStatementInfo();
  const unmatchedLines = getUnmatchedVehicleLines(result?.unmatched_vehicles);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragOver(false);
      }}
    >
      <div className="bg-white rounded-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 shadow-2xl relative animate-in fade-in zoom-in-95">
        <div className="flex justify-between items-center border-b pb-3 mb-4">
          <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-indigo-600" /> Upload Statement & Reconcile
          </h3>
          <button onClick={handleClose} className="p-1 text-gray-400 hover:text-gray-600 rounded cursor-pointer">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mb-4">
          <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block mb-2">
            Select Statement Type
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <label className={`flex flex-col p-3 rounded-xl border-2 cursor-pointer transition ${statementType === 'DIESEL' ? 'border-amber-600 bg-amber-50/50 text-amber-900 shadow-sm' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
              <div className="flex items-center gap-1.5 mb-1">
                <input type="radio" name="stmtType" value="DIESEL" checked={statementType === 'DIESEL'} onChange={() => setStatementType('DIESEL')} className="text-amber-600" />
                <span className="font-bold text-xs">⛽ Diesel</span>
              </div>
              <span className="text-[10px] text-gray-500 pl-4">HPCL / BPCL</span>
            </label>

            <label className={`flex flex-col p-3 rounded-xl border-2 cursor-pointer transition ${statementType === 'FASTAG' ? 'border-emerald-600 bg-emerald-50/50 text-emerald-900 shadow-sm' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
              <div className="flex items-center gap-1.5 mb-1">
                <input type="radio" name="stmtType" value="FASTAG" checked={statementType === 'FASTAG'} onChange={() => setStatementType('FASTAG')} className="text-emerald-600" />
                <span className="font-bold text-xs">🚗 FASTag</span>
              </div>
              <span className="text-[10px] text-gray-500 pl-4">ICICI/IDFC/NETC</span>
            </label>

            <label className={`flex flex-col p-3 rounded-xl border-2 cursor-pointer transition ${statementType === 'OMNI' ? 'border-purple-600 bg-purple-50/50 text-purple-900 shadow-sm' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
              <div className="flex items-center gap-1.5 mb-1">
                <input type="radio" name="stmtType" value="OMNI" checked={statementType === 'OMNI'} onChange={() => setStatementType('OMNI')} className="text-purple-600" />
                <span className="font-bold text-xs">💳 Omni Card</span>
              </div>
              <span className="text-[10px] text-gray-500 pl-4">Field Expenses</span>
            </label>

            <label className={`flex flex-col p-3 rounded-xl border-2 cursor-pointer transition ${statementType === 'IFLEET' ? 'border-blue-600 bg-blue-50/50 text-blue-900 shadow-sm' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
              <div className="flex items-center gap-1.5 mb-1">
                <input type="radio" name="stmtType" value="IFLEET" checked={statementType === 'IFLEET'} onChange={() => setStatementType('IFLEET')} className="text-blue-600" />
                <span className="font-bold text-xs">🏦 I-Fleet</span>
              </div>
              <span className="text-[10px] text-gray-500 pl-4">Float Loads</span>
            </label>
          </div>
        </div>

        <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl mb-4 text-xs">
          <span className="font-bold text-slate-800 block mb-0.5">{currentInfo.title}</span>
          <p className="text-gray-500 leading-relaxed text-[11px]">{currentInfo.desc}</p>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".xlsx,.xls,.csv,.zip"
          disabled={uploading}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            addIncomingFiles(Array.from(e.target.files || []));
            e.target.value = '';
          }}
          className="hidden"
        />

        <div
          role="button"
          tabIndex={uploading ? -1 : 0}
          aria-disabled={uploading}
          onClick={() => {
            if (!uploading) fileInputRef.current?.click();
          }}
          onKeyDown={(e) => {
            if (!uploading && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragEnter={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!uploading) setIsDragOver(true);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) {
              e.dataTransfer.dropEffect = uploading ? 'none' : 'copy';
            }
            if (!uploading && !isDragOver) setIsDragOver(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!e.currentTarget.contains(e.relatedTarget)) {
              setIsDragOver(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragOver(false);
            if (uploading) return;
            if (e.dataTransfer?.files?.length) {
              addIncomingFiles(Array.from(e.dataTransfer.files));
            }
          }}
          className={`border-2 border-dashed rounded-xl p-6 text-center mb-3 transition-all outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
            uploading
              ? 'border-gray-200 bg-gray-100 opacity-70 cursor-not-allowed'
              : isDragOver
              ? 'border-indigo-500 bg-indigo-50/70 scale-[1.01] cursor-copy'
              : 'border-gray-300 bg-gray-50 hover:border-indigo-400 cursor-pointer'
          }`}
        >
          <UploadCloud
            className={`h-8 w-8 mx-auto mb-2 transition-colors ${
              isDragOver && !uploading ? 'text-indigo-600' : 'text-gray-400'
            }`}
          />
          <p className={`text-xs font-bold ${isDragOver && !uploading ? 'text-indigo-700' : 'text-slate-700'}`}>
            {isDragOver && !uploading
              ? 'Drop your Excel / CSV / ZIP file(s) here'
              : 'Drag & drop your Excel / CSV / ZIP file(s) here'}
          </p>
          <p className="text-[11px] text-gray-400 mt-1 mb-3">
            {currentInfo.hint}
          </p>
          <button
            type="button"
            disabled={uploading}
            onClick={(e) => {
              e.stopPropagation();
              if (!uploading) fileInputRef.current?.click();
            }}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition shadow-sm ${
              uploading
                ? 'bg-slate-400 text-white cursor-not-allowed'
                : 'bg-slate-900 hover:bg-slate-800 text-white cursor-pointer'
            }`}
          >
            Choose files
          </button>
        </div>

        {fileError && (
          <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-[11px] text-rose-700 flex items-start gap-2 mb-3">
            <AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{fileError}</span>
          </div>
        )}

        {files.length > 0 && (
          <div className="mb-4">
            <div className="flex items-center justify-between mb-1.5 px-0.5">
              <span className="text-[11px] font-bold text-slate-600">
                {files.length} file{files.length === 1 ? '' : 's'} ready to upload
              </span>
              {files.length >= 2 && (
                <button
                  type="button"
                  disabled={uploading}
                  onClick={(e) => {
                    e.stopPropagation();
                    setFiles([]);
                    setFileError('');
                  }}
                  className={`text-[11px] font-semibold transition ${
                    uploading
                      ? 'text-gray-400 cursor-not-allowed'
                      : 'text-rose-600 hover:text-rose-700 hover:underline cursor-pointer'
                  }`}
                >
                  Clear all
                </button>
              )}
            </div>
            <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
              {files.map((file) => {
                const key = getStatementFileKey(file);
                return (
                  <div
                    key={key}
                    className="flex items-center justify-between gap-2 px-3 py-2 bg-white border border-gray-200 rounded-xl text-xs shadow-sm"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileSpreadsheet className="h-4 w-4 text-indigo-600 shrink-0" />
                      <span className="font-semibold text-slate-800 truncate" title={file.name}>
                        {file.name}
                      </span>
                      <span className="text-[10px] text-gray-400 shrink-0">
                        ({formatStatementFileSize(file.size)})
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={uploading}
                      aria-label={`Remove ${file.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveFile(key);
                      }}
                      className={`p-1 rounded-lg transition shrink-0 ${
                        uploading
                          ? 'text-gray-300 cursor-not-allowed'
                          : 'text-gray-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer'
                      }`}
                      title="Remove file"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {result && (
          <div className="space-y-2.5 mb-4">
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900">
              <p className="font-bold flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>
                  {result.message || `Imported ${result.entries_added ?? 0} new, ${result.duplicates_overwritten || 0} duplicate(s) overwritten`}
                </span>
              </p>
              <div className="flex flex-wrap gap-1.5 mt-2 text-[11px] font-semibold">
                {result.records_parsed !== undefined && (
                  <span className="bg-white/80 border border-emerald-200 rounded-md px-2 py-0.5 text-slate-700">
                    Parsed: {result.records_parsed}
                  </span>
                )}
                <span className="bg-white/80 border border-emerald-200 rounded-md px-2 py-0.5 text-emerald-800">
                  Added: {result.entries_added ?? 0}
                </span>
                {(result.duplicates_overwritten || 0) > 0 && (
                  <span className="bg-amber-100/80 border border-amber-200 rounded-md px-2 py-0.5 text-amber-800">
                    Overwritten: {result.duplicates_overwritten}
                  </span>
                )}
                {(result.unmatched_records || 0) > 0 && (
                  <span className="bg-rose-100/80 border border-rose-200 rounded-md px-2 py-0.5 text-rose-800">
                    Unmatched: {result.unmatched_records}
                  </span>
                )}
              </div>
              {result.duplicates_skipped > 0 && (
                <p className="text-emerald-700 mt-1.5">• {result.duplicates_skipped} duplicate entries safely skipped.</p>
              )}
            </div>

            {Array.isArray(result.parse_errors) && result.parse_errors.length > 0 && (
              <div className="p-3 bg-rose-50 border border-rose-300 rounded-xl text-xs text-rose-900">
                <p className="font-bold flex items-center gap-1.5 text-rose-800">
                  <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                  <span>File Parse Errors ({result.parse_errors.length})</span>
                </p>
                <ul className="mt-1.5 max-h-28 overflow-y-auto space-y-1 text-[11px] font-mono">
                  {result.parse_errors.map((errMsg, idx) => (
                    <li key={idx} className="bg-white/80 border border-rose-200 rounded px-2 py-1">
                      {errMsg}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {result.duplicates_overwritten > 0 && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold flex items-center gap-1.5 text-amber-800">
                    <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" />
                    <span>
                      Duplicate found — old entry removed &amp; overwritten on correct trip ({result.duplicates_overwritten})
                    </span>
                  </p>
                  {Array.isArray(result.overwritten_details) && result.overwritten_details.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowOverwrittenDetails((prev) => !prev)}
                      className="text-[11px] font-bold text-amber-800 hover:underline shrink-0 flex items-center gap-0.5 cursor-pointer"
                    >
                      {showOverwrittenDetails ? 'Hide' : `Details (${result.overwritten_details.length})`}
                      <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showOverwrittenDetails ? 'rotate-180' : ''}`} />
                    </button>
                  )}
                </div>
                {showOverwrittenDetails && Array.isArray(result.overwritten_details) && result.overwritten_details.length > 0 && (
                  <ul className="mt-2 max-h-36 overflow-y-auto space-y-1 pr-1 border-t border-amber-200/80 pt-2 text-[11px] text-amber-900">
                    {result.overwritten_details.map((item, idx) => (
                      <li key={idx} className="bg-white/70 border border-amber-200/60 rounded-lg px-2.5 py-1.5 leading-snug">
                        {formatOverwrittenDetail(item)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {result.unmatched_records > 0 && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-900">
                <p className="font-bold flex items-center gap-1.5 text-rose-800">
                  <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                  <span>
                    {result.unmatched_records} unmatched record{result.unmatched_records === 1 ? '' : 's'} had no matching vehicle in system
                  </span>
                </p>
                {unmatchedLines.length > 0 && (
                  <ul className="mt-2 max-h-32 overflow-y-auto space-y-1 pr-1 border-t border-rose-200/80 pt-2 text-[11px] font-mono text-rose-900">
                    {unmatchedLines.map((line, idx) => (
                      <li key={idx} className="bg-white/70 border border-rose-200/60 rounded-lg px-2.5 py-1">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 border-t pt-3">
          <button onClick={handleClose} className="px-4 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-100 rounded-xl cursor-pointer">
            Close
          </button>
          <button 
            onClick={handleUpload}
            disabled={uploading || files.length === 0}
            className={`px-5 py-2 text-xs font-bold text-white rounded-xl shadow-sm transition ${uploading || files.length === 0 ? 'bg-slate-400 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-700 cursor-pointer'}`}
          >
            {uploading ? "Sorting & Importing..." : "Sort by Vehicle & Import"}
          </button>
        </div>
      </div>
    </div>
  );
}

function parseJsonArraySafe(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

const DRIVER_ADV_TEXT_REGEX = /\bADV(?:\.|ANCE\b|\b)/i;

function colLetter(idx0) {
  let n = idx0;
  let letters = '';
  while (n >= 0) {
    letters = String.fromCharCode((n % 26) + 65) + letters;
    n = Math.floor(n / 26) - 1;
  }
  return letters;
}

function roundNearest500(val) {
  const num = parseFloat(val) || 0;
  if (num <= 0) return 0;
  return Math.floor((num / 500) + 0.5) * 500;
}

function computeDriverAdvPaidFromHisaab(entries) {
  const arr = parseJsonArraySafe(entries);
  let total = 0;
  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;
    const cat = String(entry.category || '').trim().toLowerCase();
    if (cat === 'driver advance' || cat === 'advance' || cat === 'driver_advance') {
      total += parseFloat(entry.amount) || 0;
    } else if (cat === 'miscellaneous') {
      const text = `${entry.reason || ''} ${entry.place || ''}`.trim();
      if (DRIVER_ADV_TEXT_REGEX.test(text)) {
        total += parseFloat(entry.amount) || 0;
      }
    }
  }
  return parseFloat(total.toFixed(2));
}

/**
 * Appends a TOTAL summary row using =SUM(col2:col{lastDataRow}) across numeric columns
 * while preserving the exact column keys and order of the sheet.
 */
function buildTotalRow(templateRow, labelKey, sumColLettersByKey, lastDataRow) {
  const totalRow = {};
  Object.keys(templateRow).forEach((key) => {
    if (key === labelKey) {
      totalRow[key] = 'TOTAL';
    } else if (sumColLettersByKey[key]) {
      const col = sumColLettersByKey[key];
      totalRow[key] = `=SUM(${col}2:${col}${lastDataRow})`;
    } else {
      totalRow[key] = '';
    }
  });
  return totalRow;
}

function parseEntryTimestamp(dateTimeStr, fallbackDateStr) {
  const raw = String(dateTimeStr || fallbackDateStr || '').trim();
  if (!raw) return 0;

  // Match DD-MM-YYYY or DD/MM/YYYY with optional time HH:MM(:SS)
  const dmyMatch = raw.match(/^(\d{2})[-/](\d{2})[-/](\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (dmyMatch) {
    const [, dd, mm, yyyy, hh = '0', min = '0', ss = '0'] = dmyMatch;
    return new Date(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(min), Number(ss)).getTime();
  }

  // Match YYYY-MM-DD with optional time
  const ymdMatch = raw.match(/^(\d{4})[-/](\d{2})[-/](\d{2})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (ymdMatch) {
    const [, yyyy, mm, dd, hh = '0', min = '0', ss = '0'] = ymdMatch;
    return new Date(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(min), Number(ss)).getTime();
  }

  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

const OMNI_IFLEET_SOURCE_REGEX = /omni|i_fleet|i-fleet|ifleet|\(card\s+by\s+/i;

function isOmniOrIFleetEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const text = `${entry.source_file || ''} ${entry.source || ''} ${entry.reason || ''}`;
  return OMNI_IFLEET_SOURCE_REGEX.test(text);
}

function detectCardSourceBadge(entry) {
  const text = `${entry?.source_file || ''} ${entry?.source || ''} ${entry?.reason || ''}`.toUpperCase();
  if (text.includes('I_FLEET') || text.includes('I-FLEET') || text.includes('IFLEET')) return 'I-FLEET';
  return 'OMNI';
}

function isDriverAdvanceHisaabEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (isOmniOrIFleetEntry(entry)) return false;
  const cat = String(entry.category || '').trim().toLowerCase();
  if (cat === 'driver advance' || cat === 'advance' || cat === 'driver_advance') return true;
  if (cat === 'miscellaneous') {
    const text = `${entry.reason || ''} ${entry.place || ''}`.trim();
    return DRIVER_ADV_TEXT_REGEX.test(text);
  }
  return false;
}

function formatRunningSheetDate(dateStr) {
  if (!dateStr) return '-';
  const s = String(dateStr).trim();
  const dmyMatch = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);
  if (dmyMatch) return `${dmyMatch[1]}-${dmyMatch[2]}-${dmyMatch[3]}`;
  return formatDate(s);
}

function resolveDefaultRunningSheetType(trip, assetFallback) {
  const ct = String(trip?.compensation_type || assetFallback?.compensation_type || '').trim();
  if (ct === 'KM_22_25') return 'TYPE_2';
  if (ct === 'SALARY' || ct === 'Salary Based') return 'TYPE_3';
  if (ct === 'CUSTOM') {
    const rate = parseFloat(trip?.per_km_rate ?? assetFallback?.per_km_rate ?? 0);
    const mile = parseFloat(trip?.mileage ?? assetFallback?.mileage ?? 0);
    const sal = parseFloat(trip?.fixed_salary ?? assetFallback?.fixed_salary ?? 0);
    if (sal > 0 && rate <= 0) return 'TYPE_3';
    if (Math.abs(rate - 22.25) < 0.01 && mile === 0) return 'TYPE_2';
  }
  return 'TYPE_1';
}

function computeSpanDaysInclusive(startStr, endStr) {
  if (!startStr || !endStr) return 1;
  const sMs = parseEntryTimestamp(startStr);
  const eMs = parseEntryTimestamp(endStr);
  if (!sMs || !eMs || eMs < sMs) return 1;
  return Math.max(1, Math.round((eMs - sMs) / (1000 * 60 * 60 * 24)) + 1);
}

const OTHERS_MISC_FIELDS = [
  { key: 'da', label: 'Driver Allowance (DA)' },
  { key: 'loading', label: 'Loading (L)' },
  { key: 'unloading', label: 'Unloading (UL)' },
  { key: 'billing', label: 'Billing' },
  { key: 'border', label: 'Border' },
  { key: 'airGrease', label: 'Air / Grease' },
  { key: 'others', label: 'Others' },
];

const EMPTY_OTHERS_MISC = {
  da: '0',
  loading: '0',
  unloading: '0',
  billing: '0',
  border: '0',
  airGrease: '0',
  others: '0',
};

function extractInitialOthersMisc(entries) {
  const sums = { da: 0, loading: 0, unloading: 0, billing: 0, border: 0, airGrease: 0, others: 0 };
  for (const e of entries || []) {
    const amt = parseFloat(e?.amount || 0);
    if (!amt) continue;
    const text = `${e.category || ''} ${e.place || ''} ${e.reason || ''}`.toLowerCase();
    if (/\bda\b|driver\s*allowance|food|bhatta/.test(text)) sums.da += amt;
    else if (/unloading|\bul\b/.test(text)) sums.unloading += amt;
    else if (/loading/.test(text)) sums.loading += amt;
    else if (/billing|\bbill\b/.test(text)) sums.billing += amt;
    else if (/border/.test(text)) sums.border += amt;
    else if (/air|grease|tyre|tire|puncture/.test(text)) sums.airGrease += amt;
    else sums.others += amt;
  }
  const out = {};
  for (const k of Object.keys(sums)) {
    out[k] = sums[k] ? String(parseFloat(sums[k].toFixed(2))) : '0';
  }
  return out;
}

// --- RUNNING SHEET RECEIPT MODAL (3-TYPE MULTI-PAGE REGISTER FORMAT) ---
function ReadOnlyReceiptModal({ isOpen, onClose, tripSummary, selectedTrips, assetFallback }) {
  const receiptRef = useRef(null);

  const inputTrips = Array.isArray(selectedTrips) && selectedTrips.length > 0
    ? selectedTrips
    : (tripSummary ? [tripSummary] : []);

  const [loading, setLoading] = useState(false);
  const [fullTrips, setFullTrips] = useState([]);
  const [showAllTolls, setShowAllTolls] = useState(false);
  const [sheetTypeOverride, setSheetTypeOverride] = useState(null);
  const [manualKmInput, setManualKmInput] = useState('');
  const [dieselRateOverride, setDieselRateOverride] = useState('');
  const [driverFuelRateInput, setDriverFuelRateInput] = useState('99');
  const [othersMisc, setOthersMisc] = useState(EMPTY_OTHERS_MISC);

  // Type 3 manual entry controls
  const [salaryMonthlyInput, setSalaryMonthlyInput] = useState('');
  const [salaryTripDaysInput, setSalaryTripDaysInput] = useState('');
  const [salaryDirectOverride, setSalaryDirectOverride] = useState('');
  const [salaryDaInput, setSalaryDaInput] = useState('0');
  const [salaryFixExpInput, setSalaryFixExpInput] = useState('0');
  const [openingTankInput, setOpeningTankInput] = useState('0');
  const [closingTankInput, setClosingTankInput] = useState('0');

  const firstVehicle = (inputTrips[0]?.vehicle_number || '').toUpperCase().trim();
  const isMultiInput = inputTrips.length > 1;

  const handlePrint = useA4Print({
    contentRef: receiptRef,
    documentTitle: isMultiInput ? `Combined_Running_Sheet_${firstVehicle}` : `Running_Sheet_${firstVehicle}`
  });

  const tripIdsKey = inputTrips.map(t => t.trip_id).join(',');

  useEffect(() => {
    if (isOpen && inputTrips.length > 0) {
      setLoading(true);
      setShowAllTolls(false);
      setSheetTypeOverride(null);
      setDieselRateOverride('');
      setDriverFuelRateInput('99');
      setSalaryDirectOverride('');
      setSalaryDaInput('0');
      setSalaryFixExpInput('0');
      const initSumKm = inputTrips.reduce((s, t) => s + parseFloat(t?.total_km || 0), 0);
      setManualKmInput(String(initSumKm));
      Promise.all(
        inputTrips.map(t =>
          t?.trip_id
            ? axios.get(`${API_BASE}/trips/details/${t.trip_id}`).then(res => res.data).catch(() => t)
            : Promise.resolve(t)
        )
      )
        .then(results => {
          setFullTrips(results);
          const p0 = results[0] || inputTrips[0] || {};
          const resolvedSumKm = results.reduce((s, t) => s + parseFloat(t?.total_km || 0), 0);
          setManualKmInput(String(resolvedSumKm));

          const salInit = parseFloat(p0.fixed_salary ?? assetFallback?.fixed_salary ?? 0);
          setSalaryMonthlyInput(salInit > 0 ? String(salInit) : '');

          const sDates = results.map(t => t.trip_start_date).filter(Boolean).sort();
          const eDates = results.map(t => t.actual_delivery_date || t.unloading_date || t.finance_unloading_date || t.trip_start_date).filter(Boolean).sort();
          const daysInit = computeSpanDaysInclusive(sDates[0] || p0.trip_start_date, eDates[eDates.length - 1] || p0.actual_delivery_date || p0.unloading_date);
          setSalaryTripDaysInput(String(daysInit));

          const openT = results.reduce((s, t) => s + parseFloat(t.diesel_opening_tank || 0), 0);
          const closeT = results.reduce((s, t) => s + parseFloat(t.diesel_closing_tank || 0), 0);
          setOpeningTankInput(String(openT));
          setClosingTankInput(String(closeT));

          const nonAdvMisc = results.flatMap(t => {
            const hisaab = parseJsonArraySafe(t.driver_hisaab_entries);
            return hisaab.filter(x => {
              if (!x || typeof x !== 'object') return false;
              if (String(x.category || '').trim().toLowerCase() === 'diesel') return false;
              if (isOmniOrIFleetEntry(x)) return false;
              if (isDriverAdvanceHisaabEntry(x)) return false;
              return parseFloat(x.amount || 0) !== 0;
            });
          });
          setOthersMisc(extractInitialOthersMisc(nonAdvMisc));
        })
        .finally(() => setLoading(false));
    } else {
      setFullTrips([]);
      setOthersMisc(EMPTY_OTHERS_MISC);
    }
  }, [isOpen, tripIdsKey]);

  if (!isOpen || inputTrips.length === 0) return null;

  const tripsList = fullTrips.length > 0 ? fullTrips : inputTrips;
  const isMultiTrip = tripsList.length > 1;
  const primaryTrip = tripsList[0];

  const defaultSheetType = resolveDefaultRunningSheetType(primaryTrip, assetFallback);
  const activeType = sheetTypeOverride || defaultSheetType;

  const vehicleNo = (primaryTrip.vehicle_number || '').toUpperCase().trim();
  const currentOwner = (primaryTrip.owner_name || '').toUpperCase();
  const companyName = currentOwner === 'JFC' ? "JAIN FREIGHT CARRIER" : "JAIPUR TRANSPORT AGENCY";

  const uniqueDrivers = [...new Set(tripsList.map(t => (t.driver_name || assetFallback?.driver_name || '').trim()).filter(Boolean))];
  const driverDisplay = uniqueDrivers.length > 0 ? uniqueDrivers.join(', ') : 'N/A';

  const startDates = tripsList.map(t => t.trip_start_date).filter(Boolean).sort();
  const endDates = tripsList.map(t => t.actual_delivery_date || t.unloading_date || t.finance_unloading_date || t.trip_start_date).filter(Boolean).sort();
  const earliestStart = startDates[0] || primaryTrip.trip_start_date;
  const latestEnd = endDates[endDates.length - 1] || primaryTrip.actual_delivery_date || primaryTrip.unloading_date;

  const summedTripKm = tripsList.reduce((sum, t) => sum + parseFloat(t.total_km || 0), 0);
  const parsedManualKm = parseFloat(manualKmInput);
  const finalKm = manualKmInput !== '' && !Number.isNaN(parsedManualKm) && parsedManualKm >= 0 ? parsedManualKm : summedTripKm;
  const isKmEdited = Math.abs(finalKm - summedTripKm) > 0.01;

  const sortChronologically = (a, b) => {
    const msA = parseEntryTimestamp(a.txn_time || a.date || a.acct_time, a._fallbackDate);
    const msB = parseEntryTimestamp(b.txn_time || b.date || b.acct_time, b._fallbackDate);
    if (msA !== msB) return msA - msB;
    return String(a.txn_time || a.date || '').localeCompare(String(b.txn_time || b.date || ''));
  };

  // HSD (Diesel) from driver_hisaab_entries where category === 'Diesel'
  const dieselEntries = tripsList.flatMap(t => {
    const hisaab = parseJsonArraySafe(t.driver_hisaab_entries);
    return hisaab
      .filter(x => String(x?.category || '').trim().toLowerCase() === 'diesel')
      .map(x => ({
        ...x,
        _tripRef: t.tracking_number || `#${t.trip_id}`,
        _fallbackDate: t.trip_start_date
      }));
  }).sort(sortChronologically);

  const totalHsdL = dieselEntries.reduce((s, d) => s + parseFloat(d.liters || 0), 0);
  const totalHsdPumpAmt = dieselEntries.reduce((s, d) => s + parseFloat(d.amount || 0), 0);

  // UNIFIED ADV LIST: ALL Omni Card / I-Fleet disbursed rows + ALL Driver Advance rows (deduped, strictly NO party advance_details)
  const unifiedAdvances = tripsList.flatMap(t => {
    const tripRef = t.tracking_number || `#${t.trip_id}`;
    const collected = [];
    const seenLedgerCounts = new Map();

    // 1. Primary source: employee_ledger OMNI / I_FLEET disbursed rows
    const cardAdvRows = Array.isArray(t.card_advances) ? t.card_advances : [];
    for (const row of cardAdvRows) {
      const amt = parseFloat(row.amount || 0);
      if (amt <= 0) continue;
      const dateStr = String(row.transaction_date || row.date || t.trip_start_date || '').slice(0, 10);
      const countKey = `${dateStr}__${amt.toFixed(2)}`;
      seenLedgerCounts.set(countKey, (seenLedgerCounts.get(countKey) || 0) + 1);
      collected.push({
        date: dateStr,
        amount: amt,
        sourceType: `${detectCardSourceBadge(row)} Card`,
        notes: [row.expense_category, row.recipient_name, row.raw_notes].filter(Boolean).join(' - '),
        _tripRef: tripRef,
        _fallbackDate: t.trip_start_date
      });
    }

    // 2. Hisaab rows: Omni/I-Fleet tagged (not duplicate of card_advances) OR Driver Advance / ADV.
    const hisaab = parseJsonArraySafe(t.driver_hisaab_entries);
    for (const x of hisaab) {
      if (!x || typeof x !== 'object') continue;
      if (String(x.category || '').trim().toLowerCase() === 'diesel') continue;

      const isOmni = isOmniOrIFleetEntry(x);
      const isDrvAdv = isDriverAdvanceHisaabEntry(x);
      if (!isOmni && !isDrvAdv) continue;

      const amt = parseFloat(x.amount || 0);
      if (amt <= 0) continue;
      const dateStr = String(x.date || t.trip_start_date || '').slice(0, 10);

      if (isOmni) {
        const countKey = `${dateStr}__${amt.toFixed(2)}`;
        const remainingSeen = seenLedgerCounts.get(countKey) || 0;
        if (remainingSeen > 0) {
          seenLedgerCounts.set(countKey, remainingSeen - 1);
          continue;
        }
      }

      collected.push({
        date: dateStr,
        amount: amt,
        sourceType: isOmni ? `${detectCardSourceBadge(x)} Card` : (x.category || 'Driver Advance'),
        notes: [x.place, x.reason].filter(Boolean).join(' - '),
        _tripRef: tripRef,
        _fallbackDate: t.trip_start_date
      });
    }

    return collected;
  }).sort(sortChronologically);

  const totalAdvPaid = unifiedAdvances.reduce((s, a) => s + parseFloat(a.amount || 0), 0);

  // Non-Diesel, non-ADV road expenses (Repair, Bhatta, Loading/Unloading, Misc notes, etc.)
  const otherRoadExpenses = tripsList.flatMap(t => {
    const hisaab = parseJsonArraySafe(t.driver_hisaab_entries);
    return hisaab
      .filter(x => {
        if (!x || typeof x !== 'object') return false;
        const catLow = String(x.category || '').trim().toLowerCase();
        if (catLow === 'diesel') return false;
        if (isOmniOrIFleetEntry(x)) return false;
        if (isDriverAdvanceHisaabEntry(x)) return false;
        return parseFloat(x.amount || 0) !== 0;
      })
      .map(x => ({
        ...x,
        _tripRef: t.tracking_number || `#${t.trip_id}`,
        _fallbackDate: t.trip_start_date
      }));
  }).sort(sortChronologically);

  const totalOtherRoadExp = otherRoadExpenses.reduce((s, e) => s + parseFloat(e.amount || 0), 0);

  // FASTag Toll entries (no Closing Wallet Balance shown on Page 1)
  const sortedFastagDetails = tripsList.flatMap(t => {
    const ft = parseJsonArraySafe(t.fastag_details);
    return ft.map(f => ({
      ...f,
      _tripRef: t.tracking_number || `#${t.trip_id}`,
      _fallbackDate: t.trip_start_date
    }));
  }).sort(sortChronologically);

  const totalActualFastag = sortedFastagDetails.reduce((s, f) => s + parseFloat(f.amount || 0), 0);

  // --- PER-TYPE CALCULATIONS (ALL LIVE FROM finalKm) ---
  // TYPE 1: Car (₹4.5/km • 5.5 km/L) — deducts ALL ADV rows (totalAdvPaid)
  const type1WageTotal = finalKm * 4.5;
  const type1EstAdv = finalKm * 3.5;
  const type1EstRem = finalKm * 1.0;
  const type1AllowedHsdL = finalKm / 5.5;
  const type1SavedL = type1AllowedHsdL - totalHsdL;
  const computedAvgFuelRate = totalHsdL > 0 ? (totalHsdPumpAmt / totalHsdL) : 0;
  const effectiveDieselRate = dieselRateOverride !== '' ? (parseFloat(dieselRateOverride) || 0) : computedAvgFuelRate;
  const type1MileageBonus = effectiveDieselRate > 0 ? parseFloat((type1SavedL * effectiveDieselRate).toFixed(2)) : 0;
  const type1TotalEarned = parseFloat((type1WageTotal + type1MileageBonus).toFixed(2));
  const type1Net = parseFloat((type1TotalEarned - totalAdvPaid).toFixed(2));

  // TYPE 2: Truck (₹22.25/km • No Mileage) — uses driverFuelRate (default ₹99/L) + editable Others (Misc.)
  const driverFuelRate = driverFuelRateInput === '' ? 0 : (parseFloat(driverFuelRateInput) ?? 99);
  const type2DriverFuelAmt = parseFloat((totalHsdL * driverFuelRate).toFixed(2));
  const type2OthersTotal = parseFloat(
    OTHERS_MISC_FIELDS.reduce((sum, f) => sum + (parseFloat(othersMisc[f.key]) || 0), 0).toFixed(2)
  );
  const type2Gross = parseFloat((finalKm * 22.25).toFixed(2));
  // Others sign: +type2OthersTotal deducts Others from grossValue; change to -type2OthersTotal here to reimburse instead.
  const type2Expenses = parseFloat((type2DriverFuelAmt + totalActualFastag + totalAdvPaid + type2OthersTotal).toFixed(2));
  const type2Net = parseFloat((type2Gross - type2Expenses).toFixed(2));

  // TYPE 3: Salary Based (Manual controls)
  const type3MonthlySalary = parseFloat(salaryMonthlyInput) || 0;
  const type3Days = Math.max(1, parseFloat(salaryTripDaysInput) || 1);
  const type3ProRatedSalary = parseFloat(((type3MonthlySalary / 30) * type3Days).toFixed(2));
  const hasDirectSalaryOverride = salaryDirectOverride !== '' && !Number.isNaN(parseFloat(salaryDirectOverride));
  const type3TripSalary = hasDirectSalaryOverride ? parseFloat(salaryDirectOverride) || 0 : type3ProRatedSalary;
  const type3Da = parseFloat(salaryDaInput) || 0;
  const type3FixExp = parseFloat(salaryFixExpInput) || 0;
  const type3OpeningTank = parseFloat(openingTankInput) || 0;
  const type3ClosingTank = parseFloat(closingTankInput) || 0;
  const type3NetTankConsumed = Math.max(0, (type3OpeningTank + totalHsdL) - type3ClosingTank);
  const type3Mileage = parseFloat(primaryTrip.mileage ?? assetFallback?.mileage ?? 0);
  const type3AllowedHsd = type3Mileage > 0 ? (finalKm / type3Mileage) : null;
  const type3PassExp = parseFloat((totalActualFastag + type3Da + type3FixExp + totalOtherRoadExp).toFixed(2));
  const type3RouteAdv = parseFloat((totalAdvPaid + totalActualFastag).toFixed(2));
  const type3CashDiff = parseFloat((type3PassExp - type3RouteAdv).toFixed(2));
  const type3Net = parseFloat((type3TripSalary + type3CashDiff).toFixed(2));

  const netFinalSettlement = activeType === 'TYPE_1' ? type1Net : activeType === 'TYPE_2' ? type2Net : type3Net;
  const isJama = netFinalSettlement >= 0;

  const sheetHeaderTitle =
    activeType === 'TYPE_1'
      ? 'TYPE 1: CAR RUNNING SHEET (₹4.5/KM • 5.5 KM/L) — PAGE 1: SUMMARY'
      : activeType === 'TYPE_2'
      ? 'TYPE 2: TRUCK RUNNING SHEET (₹22.25/KM • NO MILEAGE) — PAGE 1: SUMMARY'
      : 'TYPE 3: SALARY BASED RUNNING SHEET — PAGE 1: SUMMARY';

  const tripTableTitle =
    activeType === 'TYPE_1' ? 'TRIP KMs & WAGE' : activeType === 'TYPE_2' ? 'RUNNING FREIGHT' : 'ROUTE TRIPS';

  return (
    <div className="fixed inset-0 z-[60] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white w-full max-w-5xl rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[95vh] animate-in fade-in zoom-in-95">
        {/* TOP MODAL BAR */}
        <div className="flex flex-wrap justify-between items-center gap-2 p-3.5 border-b bg-gray-50 print:hidden">
          <div className="flex items-center gap-2">
            <Receipt className="h-5 w-5 text-indigo-600" />
            <h3 className="font-bold text-slate-800 text-sm md:text-base">
              {isMultiTrip ? `Combined Running Sheet (${tripsList.length} Trips)` : 'Trip Running Sheet & Settlement'}
            </h3>
            <span className="bg-slate-200 text-slate-700 text-[10px] font-bold px-2 py-0.5 rounded">REGISTER FORMAT</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 bg-white border border-gray-200 rounded-lg p-1 text-[11px] font-bold">
              {[
                { id: 'TYPE_1', label: 'Type 1 (₹4.5)' },
                { id: 'TYPE_2', label: 'Type 2 (₹22.25)' },
                { id: 'TYPE_3', label: 'Type 3 (Salary)' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSheetTypeOverride(opt.id)}
                  className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                    activeType === opt.id
                      ? 'bg-slate-900 text-white shadow-sm'
                      : 'text-gray-600 hover:bg-gray-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button onClick={onClose} className="p-1.5 hover:bg-gray-200 rounded-lg text-gray-500 cursor-pointer">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 bg-slate-100 print:overflow-visible print:max-h-none print:p-0 print:bg-white">
          {loading ? (
            <div className="flex justify-center items-center py-20 text-gray-400">
              <Loader2 className="h-8 w-8 animate-spin mr-2" /> Loading Running Sheet...
            </div>
          ) : (
            <div ref={receiptRef} className="print-sheet-container bg-white p-6 mx-auto shadow-sm border border-gray-200 rounded-xl max-w-4xl text-xs print:p-0 print:border-none print:shadow-none font-sans">

              {/* TYPE 3 MANUAL SALARY & TANK CONTROLS (HIDDEN ON PRINT) */}
              {activeType === 'TYPE_3' && (
                <div className="mb-4 p-3 bg-purple-50/70 border border-purple-200 rounded-xl print:hidden">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[11px] font-black uppercase tracking-wider text-purple-900">
                      Type 3 Manual Salary &amp; Trip Controls (Editable for Sheet Preview/Print)
                    </span>
                    <span className="text-[10px] text-purple-700 font-semibold">Fleet profile untouched unless updated in Fleet Registry</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-[11px]">
                    <div>
                      <label className="block font-bold text-purple-900 mb-0.5">Monthly Salary (₹)</label>
                      <input type="number" className="w-full border border-purple-300 bg-white rounded px-2 py-1 text-xs font-bold" placeholder="e.g. 18000" value={salaryMonthlyInput} onChange={e => setSalaryMonthlyInput(e.target.value)} />
                    </div>
                    <div>
                      <label className="block font-bold text-purple-900 mb-0.5">Trip Days</label>
                      <input type="number" min="1" className="w-full border border-purple-300 bg-white rounded px-2 py-1 text-xs font-bold" value={salaryTripDaysInput} onChange={e => setSalaryTripDaysInput(e.target.value)} />
                    </div>
                    <div>
                      <label className="block font-bold text-purple-900 mb-0.5">Salary Override (₹)</label>
                      <input type="number" className="w-full border border-purple-300 bg-white rounded px-2 py-1 text-xs font-bold" placeholder="Optional" value={salaryDirectOverride} onChange={e => setSalaryDirectOverride(e.target.value)} />
                    </div>
                    <div>
                      <label className="block font-bold text-purple-900 mb-0.5">DA (₹)</label>
                      <input type="number" className="w-full border border-purple-300 bg-white rounded px-2 py-1 text-xs font-bold" value={salaryDaInput} onChange={e => setSalaryDaInput(e.target.value)} />
                    </div>
                    <div>
                      <label className="block font-bold text-purple-900 mb-0.5">Fix Exp (₹)</label>
                      <input type="number" className="w-full border border-purple-300 bg-white rounded px-2 py-1 text-xs font-bold" value={salaryFixExpInput} onChange={e => setSalaryFixExpInput(e.target.value)} />
                    </div>
                    <div>
                      <label className="block font-bold text-amber-900 mb-0.5">Open Tank (L)</label>
                      <input type="number" step="0.1" className="w-full border border-amber-300 bg-white rounded px-2 py-1 text-xs font-bold" value={openingTankInput} onChange={e => setOpeningTankInput(e.target.value)} />
                    </div>
                    <div>
                      <label className="block font-bold text-amber-900 mb-0.5">Close Tank (L)</label>
                      <input type="number" step="0.1" className="w-full border border-amber-300 bg-white rounded px-2 py-1 text-xs font-bold" value={closingTankInput} onChange={e => setClosingTankInput(e.target.value)} />
                    </div>
                  </div>
                </div>
              )}

              {/* ==================== PAGE 1: FRONT SUMMARY ==================== */}
              <div className="print-page-1" style={{ breakAfter: 'page', pageBreakAfter: 'always' }}>
                {/* Top Company & Running Sheet Type Header */}
                <div className="border-b-2 border-slate-900 pb-2 mb-2.5 flex justify-between items-end break-inside-avoid">
                  <div>
                    <h1 className="text-lg font-black text-slate-900 uppercase tracking-tight leading-none">{companyName}</h1>
                    <p className="text-[11px] font-extrabold text-blue-700 mt-1 uppercase tracking-wide">{sheetHeaderTitle}</p>
                  </div>
                  <div className="text-right">
                    <span className="text-base font-black text-slate-900">{vehicleNo}</span>
                    <p className="text-[11px] font-bold text-gray-600">{isMultiTrip ? `${tripsList.length} Selected Trips` : primaryTrip.tracking_number}</p>
                  </div>
                </div>

                {/* Metadata Row */}
                <div className="grid grid-cols-3 gap-2 bg-slate-50 border border-slate-200 rounded-xl p-2 mb-2.5 text-[11px] break-inside-avoid">
                  <div>
                    <span className="text-gray-400 block text-[9px] uppercase font-bold">Vehicle No.</span>
                    <span className="font-black text-slate-900">{vehicleNo || '-'}</span>
                  </div>
                  <div>
                    <span className="text-gray-400 block text-[9px] uppercase font-bold">Driver Name</span>
                    <span className="font-bold text-slate-800 uppercase">{driverDisplay}</span>
                  </div>
                  <div>
                    <span className="text-gray-400 block text-[9px] uppercase font-bold">{isMultiTrip ? 'Date Span' : 'Trip Date Span'}</span>
                    <span className="font-bold text-slate-800">{formatDate(earliestStart)} → {formatDate(latestEnd)}</span>
                  </div>
                </div>

                {/* ROW 1: Trip KMs & Amt (2fr) + FASTag Summary (1fr) */}
                <div className="grid grid-cols-1 md:grid-cols-[2fr_1fr] print:grid-cols-[2fr_1fr] gap-2.5 mb-2.5 break-inside-avoid">
                  {/* Left Card: Trip KMs & Amt with Editable Manual Final KM */}
                  <div className="border border-slate-300 rounded-xl overflow-hidden bg-white flex flex-col">
                    <div className="bg-slate-900 text-white px-2.5 py-1.5 flex justify-between items-center">
                      <span className="font-bold text-[10px] uppercase tracking-wider">{tripTableTitle}</span>
                      <span className="text-[10px] text-slate-300 font-semibold">{tripsList.length} {tripsList.length === 1 ? 'Trip' : 'Trips'}</span>
                    </div>
                    <table className="w-full table-fixed text-[10px] text-left flex-1">
                      <thead className="bg-slate-100 text-slate-700 font-bold border-b text-[9px]">
                        <tr>
                          <th className="p-1.5 w-[13%]">S.No.</th>
                          <th className="p-1.5 w-[45%]">Trip / Route</th>
                          <th className="p-1.5 w-[20%] text-right">KM</th>
                          <th className="p-1.5 w-[22%] text-right">Amt (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {tripsList.map((t, idx) => {
                          const tKm = parseFloat(t.total_km || 0);
                          const rowAmt = activeType === 'TYPE_1' ? tKm * 4.5 : activeType === 'TYPE_2' ? tKm * 22.25 : null;
                          return (
                            <tr key={t.trip_id || idx}>
                              <td className="p-1.5 font-bold text-slate-600">Trip-{idx + 1}</td>
                              <td className="p-1.5 text-slate-800 font-semibold truncate" title={`${t.source_city || '-'} → ${t.destination_city || '-'}`}>
                                {t.source_city || '-'} → {t.destination_city || '-'}
                              </td>
                              <td className="p-1.5 text-right font-bold text-slate-700 whitespace-nowrap">{tKm.toFixed(1)}</td>
                              <td className="p-1.5 text-right font-bold text-slate-900 whitespace-nowrap">
                                {rowAmt !== null ? `₹${rowAmt.toFixed(2)}` : <span className="text-purple-700 text-[9px]">Fixed Salary</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot className="bg-slate-100 border-t border-slate-300 font-black text-[10px]">
                        <tr>
                          <td className="p-1.5 text-slate-900">Final Total</td>
                          <td className="p-1.5 text-slate-700">
                            <span>{tripsList.length} {tripsList.length === 1 ? 'Trip' : 'Trips'}</span>
                            {isKmEdited && (
                              <span className="ml-1 text-[9px] font-semibold text-gray-500 print:hidden">(Sys: {summedTripKm.toFixed(1)})</span>
                            )}
                          </td>
                          <td className="p-1.5 text-right text-slate-900 whitespace-nowrap">
                            <span className="inline-flex items-center justify-end gap-1 print:hidden">
                              <input
                                type="number"
                                step="0.1"
                                min="0"
                                aria-label="Final KM"
                                value={manualKmInput}
                                onChange={e => setManualKmInput(e.target.value)}
                                className="w-16 border border-indigo-300 bg-white rounded px-1 py-0.5 text-right font-black text-slate-900 text-[10px] outline-none focus:ring-1 focus:ring-indigo-500"
                              />
                              {isKmEdited && (
                                <button
                                  type="button"
                                  onClick={() => setManualKmInput(String(summedTripKm))}
                                  className="text-[9px] font-bold text-indigo-600 hover:underline cursor-pointer"
                                  title="Reset to dispatch KM"
                                >
                                  Reset
                                </button>
                              )}
                            </span>
                            <span className="hidden print:inline font-black">{finalKm % 1 === 0 ? finalKm : finalKm.toFixed(1)} KM</span>
                          </td>
                          <td className="p-1.5 text-right text-blue-700 whitespace-nowrap">
                            ₹{(activeType === 'TYPE_1' ? type1WageTotal : activeType === 'TYPE_2' ? type2Gross : type3TripSalary).toFixed(2)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>

                  {/* Right Card: FASTag Summary (ONLY Toll Transactions & Total Actual FASTag — No Closing Wallet Balance) */}
                  <div className="border border-emerald-200 rounded-xl overflow-hidden bg-white flex flex-col">
                    <div className="bg-slate-800 text-white px-2.5 py-1.5 flex justify-between items-center">
                      <span className="font-bold text-[10px] uppercase tracking-wider">FASTAG</span>
                      <span className="text-[10px] text-emerald-300 font-semibold">Page 2 Logs</span>
                    </div>
                    <div className="p-2.5 space-y-2.5 flex-1 flex flex-col justify-center text-[10px]">
                      <div className="flex justify-between items-center border-b border-gray-100 pb-2">
                        <span className="text-gray-600 font-medium">Toll Transactions:</span>
                        <span className="font-black text-slate-900">{sortedFastagDetails.length} Deductions</span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-gray-600 font-medium">Total Actual FASTag:</span>
                        <span className="font-black text-emerald-700">₹{totalActualFastag.toFixed(2)}</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* ROW 2: HSD (DIESEL) TAKEN | UNIFIED 2-COLUMN ADV CARD */}
                <div className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 gap-2.5 mb-2.5 break-inside-avoid">
                  {/* Card 1: HSD (Diesel) Taken (+ Driver Fuel Rate sub-box for Type 2) */}
                  <div className="border border-amber-200 rounded-xl overflow-hidden bg-white flex flex-col">
                    <div className="bg-slate-900 text-white px-2.5 py-1.5 flex justify-between items-center gap-1">
                      <span className="font-bold text-[10px] uppercase tracking-wider truncate">HSD (DIESEL) TAKEN</span>
                      <span className="text-[10px] text-amber-300 font-bold whitespace-nowrap">{dieselEntries.length}</span>
                    </div>
                    <table className="w-full table-fixed text-[10px] text-left flex-1">
                      <thead className="bg-amber-50/70 text-amber-900 font-bold border-b text-[9px]">
                        <tr>
                          <th className="p-1.5 w-[40%]">Date</th>
                          <th className="p-1.5 w-[26%] text-right">Qty (L)</th>
                          <th className="p-1.5 w-[34%] text-right">Amount (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {dieselEntries.map((d, i) => (
                          <tr key={i}>
                            <td className="p-1.5 text-gray-700 break-words">
                              {formatRunningSheetDate(d.date)}
                              {isMultiTrip && <span className="block text-[8px] text-amber-700 font-semibold">{d._tripRef}</span>}
                            </td>
                            <td className="p-1.5 text-right font-bold text-slate-800 whitespace-nowrap">{parseFloat(d.liters || 0).toFixed(1)} L</td>
                            <td className="p-1.5 text-right font-bold text-amber-800 whitespace-nowrap">₹{parseFloat(d.amount || 0).toFixed(2)}</td>
                          </tr>
                        ))}
                        {dieselEntries.length === 0 && (
                          <tr><td colSpan="3" className="p-2.5 text-center text-gray-400 italic">No HSD entries</td></tr>
                        )}
                      </tbody>
                      <tfoot className="bg-amber-50 font-bold border-t border-amber-200 text-[10px]">
                        <tr>
                          <td className="p-1.5 text-amber-950 font-black">Pump Total</td>
                          <td className="p-1.5 text-right text-slate-900 font-black whitespace-nowrap">{totalHsdL.toFixed(1)} L</td>
                          <td className="p-1.5 text-right text-amber-950 font-black whitespace-nowrap">₹{totalHsdPumpAmt.toFixed(2)}</td>
                        </tr>
                        {activeType === 'TYPE_3' && (type3OpeningTank > 0 || type3ClosingTank > 0) && (
                          <tr className="text-[9px] text-slate-700 bg-amber-100/50">
                            <td className="p-1">Open {type3OpeningTank}L / Close {type3ClosingTank}L</td>
                            <td className="p-1 text-right font-bold" colSpan="2">Net Used: {type3NetTankConsumed.toFixed(1)} L</td>
                          </tr>
                        )}
                      </tfoot>
                    </table>

                    {/* Driver Fuel Rate Sub-Box Directly Beneath HSD Card Total (Type 2) */}
                    {activeType === 'TYPE_2' && (
                      <div className="border-t border-amber-300 bg-amber-100/70 px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-amber-950">Driver Fuel Rate (Default ₹99/L):</span>
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            aria-label="Driver Fuel Rate"
                            value={driverFuelRateInput}
                            onChange={e => setDriverFuelRateInput(e.target.value)}
                            className="w-16 border border-amber-400 bg-white rounded px-1.5 py-0.5 text-right font-black text-amber-950 print:hidden"
                          />
                          <span className="hidden print:inline font-black text-amber-950">₹{driverFuelRate}/L</span>
                        </div>
                        <span className="font-black text-amber-950 whitespace-nowrap">
                          {totalHsdL.toFixed(1)} L × ₹{driverFuelRate} = ₹{type2DriverFuelAmt.toFixed(2)}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Card 2: Strictly 2-Column ADV Card (Date | Amount (₹) + Total) */}
                  <div className="border border-indigo-200 rounded-xl overflow-hidden bg-white flex flex-col">
                    <div className="bg-slate-900 text-white px-2.5 py-1.5 flex justify-between items-center gap-1">
                      <span className="font-bold text-[10px] uppercase tracking-wider truncate">ADV (ADVANCES PAID)</span>
                      <span className="text-[10px] text-indigo-300 font-bold whitespace-nowrap">{unifiedAdvances.length}</span>
                    </div>
                    <table className="w-full table-fixed text-[10px] text-left flex-1">
                      <thead className="bg-indigo-50/70 text-indigo-900 font-bold border-b text-[9px]">
                        <tr>
                          <th className="p-1.5 w-[55%]">Date</th>
                          <th className="p-1.5 w-[45%] text-right">Amount (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {unifiedAdvances.map((a, i) => (
                          <tr key={i}>
                            <td className="p-1.5 text-gray-700 font-medium">{formatRunningSheetDate(a.date)}</td>
                            <td className="p-1.5 text-right font-bold text-indigo-800 whitespace-nowrap">₹{parseFloat(a.amount || 0).toFixed(2)}</td>
                          </tr>
                        ))}
                        {unifiedAdvances.length === 0 && (
                          <tr><td colSpan="2" className="p-2.5 text-center text-gray-400 italic">No advance entries</td></tr>
                        )}
                      </tbody>
                      <tfoot className="bg-indigo-50 font-bold border-t border-indigo-200 text-[10px]">
                        <tr>
                          <td className="p-1.5 text-indigo-950 font-black">Total</td>
                          <td className="p-1.5 text-right text-indigo-950 font-black whitespace-nowrap">₹{totalAdvPaid.toFixed(2)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>

                {/* ROW 3: TYPE-SPECIFIC CALCULATION PANELS */}
                <div className={`grid gap-2 mb-2.5 break-inside-avoid ${activeType === 'TYPE_2' ? 'grid-cols-1 md:grid-cols-3 print:grid-cols-3' : 'grid-cols-1 md:grid-cols-2 print:grid-cols-2'}`}>
                  {/* Left: Calculation (Estimate) */}
                  <div className="border border-slate-300 rounded-xl overflow-hidden bg-white">
                    <div className="bg-slate-800 text-white px-2.5 py-1.5 font-bold text-[10px] uppercase tracking-wider">
                      Calculation (Estimate)
                    </div>
                    <div className="p-2.5 space-y-1 text-[10px]">
                      {activeType === 'TYPE_1' && (
                        <>
                          <div className="flex justify-between"><span className="text-gray-600">Final KM (Manual):</span><span className="font-bold text-slate-900">{finalKm.toFixed(1)} KM</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Total Wage @ ₹4.5/km:</span><span className="font-bold text-slate-900">₹{type1WageTotal.toFixed(2)}</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Driver Adv Est. (₹3.5/km):</span><span className="font-semibold text-blue-700">₹{type1EstAdv.toFixed(2)}</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Remaining Wage (₹1.0/km):</span><span className="font-semibold text-slate-700">₹{type1EstRem.toFixed(2)}</span></div>
                          <div className="flex justify-between pt-1 border-t border-gray-100"><span className="text-gray-600 font-semibold">Allowed HSD (KM ÷ 5.5):</span><span className="font-black text-amber-800">{type1AllowedHsdL.toFixed(2)} L</span></div>
                        </>
                      )}
                      {activeType === 'TYPE_2' && (
                        <>
                          <div className="flex justify-between"><span className="text-gray-600">Final KM (Manual):</span><span className="font-bold text-slate-900">{finalKm.toFixed(1)} KM</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Fixed Rate:</span><span className="font-bold text-slate-900">₹22.25 / KM</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Est. Value:</span><span className="font-black text-slate-900">₹{type2Gross.toFixed(2)}</span></div>
                          <div className="flex justify-between pt-1 border-t border-gray-100"><span className="text-gray-600">Mileage Policy:</span><span className="font-bold text-amber-700">No Mileage Check</span></div>
                        </>
                      )}
                      {activeType === 'TYPE_3' && (
                        <>
                          <div className="flex justify-between"><span className="text-gray-600">Final KM (Manual):</span><span className="font-bold text-slate-900">{finalKm.toFixed(1)} KM</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Monthly Base Salary:</span><span className="font-bold text-slate-900">₹{type3MonthlySalary.toFixed(2)}</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Trip Days:</span><span className="font-bold text-slate-900">{type3Days} Day(s)</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">{hasDirectSalaryOverride ? 'Manual Trip Salary:' : 'Pro-rated Trip Salary:'}</span><span className="font-black text-purple-800">₹{type3TripSalary.toFixed(2)}</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Fixed Allowance (DA + Fix):</span><span className="font-bold text-slate-800">₹{(type3Da + type3FixExp).toFixed(2)}</span></div>
                          <div className="flex justify-between pt-1 border-t border-gray-100"><span className="text-gray-600">Allowed HSD:</span><span className="font-bold text-amber-800">{type3AllowedHsd !== null ? `${type3AllowedHsd.toFixed(2)} L @ ${type3Mileage} km/L` : 'Optional'}</span></div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Middle/Right: Calculation (Actual) */}
                  <div className="border border-slate-300 rounded-xl overflow-hidden bg-white">
                    <div className="bg-slate-800 text-white px-2.5 py-1.5 flex justify-between items-center">
                      <span className="font-bold text-[10px] uppercase tracking-wider">Calculation (Actual)</span>
                      {activeType === 'TYPE_1' && (
                        <div className="flex items-center gap-1 print:hidden text-[9px]">
                          <span className="text-slate-300">Rate:</span>
                          <input
                            type="number"
                            step="0.1"
                            placeholder={computedAvgFuelRate > 0 ? computedAvgFuelRate.toFixed(2) : '0'}
                            value={dieselRateOverride}
                            onChange={e => setDieselRateOverride(e.target.value)}
                            className="w-14 px-1 py-0.5 rounded text-slate-900 bg-white font-bold text-right"
                            title="Override Avg Fuel Rate (₹/L)"
                          />
                        </div>
                      )}
                    </div>
                    <div className="p-2.5 space-y-1 text-[10px]">
                      {activeType === 'TYPE_1' && (
                        <>
                          <div className="flex justify-between"><span className="text-gray-600">Actual HSD Taken:</span><span className="font-bold text-amber-800">{totalHsdL.toFixed(2)} L (₹{totalHsdPumpAmt.toFixed(2)})</span></div>
                          <div className="flex justify-between">
                            <span className="text-gray-600">HSD Saved / Excess:</span>
                            <span className={`font-bold ${type1SavedL >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              {type1SavedL >= 0 ? '+' : ''}{type1SavedL.toFixed(2)} L ({type1SavedL >= 0 ? 'Saved' : 'Excess'})
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-600">Mileage Bonus (@ ₹{effectiveDieselRate.toFixed(2)}/L):</span>
                            <span className={`font-bold ${type1MileageBonus >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              {type1MileageBonus >= 0 ? '+' : '-'}₹{Math.abs(type1MileageBonus).toFixed(2)}
                            </span>
                          </div>
                          <div className="flex justify-between pt-1 border-t border-gray-100"><span className="font-bold text-slate-800">Total Earned (Wage + Bonus):</span><span className="font-black text-slate-900">₹{type1TotalEarned.toFixed(2)}</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Less: Total ADV Paid:</span><span className="font-bold text-rose-700">-₹{totalAdvPaid.toFixed(2)}</span></div>
                          <div className="text-[9px] text-gray-500 pt-0.5">FASTag Tolls (₹{totalActualFastag.toFixed(2)}) shown as info only — not deducted.</div>
                        </>
                      )}
                      {activeType === 'TYPE_2' && (
                        <>
                          <div className="flex justify-between"><span className="text-gray-600">Gross Value:</span><span className="font-bold text-slate-900">₹{type2Gross.toFixed(2)}</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Less: HSD (@ ₹{driverFuelRate}/L):</span><span className="font-bold text-amber-800">-₹{type2DriverFuelAmt.toFixed(2)}</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Less: FASTag:</span><span className="font-bold text-emerald-700">-₹{totalActualFastag.toFixed(2)}</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Less: Advance:</span><span className="font-bold text-indigo-700">-₹{totalAdvPaid.toFixed(2)}</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Less: Others (Misc.):</span><span className="font-bold text-slate-700">-₹{type2OthersTotal.toFixed(2)}</span></div>
                          <div className="flex justify-between pt-1 border-t border-gray-100"><span className="font-bold text-slate-800">Total Expenses:</span><span className="font-black text-rose-700">₹{type2Expenses.toFixed(2)}</span></div>
                        </>
                      )}
                      {activeType === 'TYPE_3' && (
                        <>
                          <div className="flex justify-between"><span className="text-gray-600">Total Pass Expenses (FASTag+DA+Fix+Road):</span><span className="font-bold text-slate-900">₹{type3PassExp.toFixed(2)}</span></div>
                          <div className="flex justify-between"><span className="text-gray-600">Less: Route Advance (Total ADV + FASTag):</span><span className="font-bold text-indigo-700">-₹{type3RouteAdv.toFixed(2)}</span></div>
                          <div className="flex justify-between">
                            <span className="text-gray-600">Net Cash Diff (Pass − Advance):</span>
                            <span className={`font-bold ${type3CashDiff >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              {type3CashDiff >= 0 ? '+' : '-'}₹{Math.abs(type3CashDiff).toFixed(2)}
                            </span>
                          </div>
                          <div className="flex justify-between"><span className="text-gray-600">Add: Trip Salary:</span><span className="font-bold text-purple-800">+₹{type3TripSalary.toFixed(2)}</span></div>
                          <div className="flex justify-between pt-1 border-t border-gray-100"><span className="font-bold text-slate-800">Driver Earned Total:</span><span className="font-black text-slate-900">₹{type3Net.toFixed(2)}</span></div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Card 3 (TYPE 2 ONLY): Others (Misc. Expenses) Editable 7 Rows */}
                  {activeType === 'TYPE_2' && (
                    <div className="border border-slate-300 rounded-xl overflow-hidden bg-white flex flex-col">
                      <div className="bg-slate-800 text-white px-2.5 py-1.5 font-bold text-[10px] uppercase tracking-wider">
                        Others (Misc. Expenses)
                      </div>
                      <div className="p-2 space-y-1 text-[9.5px] flex-1">
                        {OTHERS_MISC_FIELDS.map(({ key, label }) => {
                          const valNum = parseFloat(othersMisc[key]) || 0;
                          return (
                            <div key={key} className="flex items-center justify-between gap-1.5">
                              <span className="text-gray-700 truncate">{label}</span>
                              <input
                                type="number"
                                step="1"
                                min="0"
                                aria-label={label}
                                value={othersMisc[key]}
                                onChange={e => setOthersMisc(prev => ({ ...prev, [key]: e.target.value }))}
                                className="w-16 border border-gray-300 rounded px-1 py-0.5 text-right font-bold text-slate-800 print:hidden"
                              />
                              <span className="hidden print:inline font-bold text-slate-900 whitespace-nowrap">₹{valNum.toFixed(2)}</span>
                            </div>
                          );
                        })}
                      </div>
                      <div className="bg-slate-100 border-t border-slate-300 px-2.5 py-1.5 flex justify-between items-center text-[10px] font-black">
                        <span className="text-slate-900">Total Others</span>
                        <span className="text-slate-900">₹{type2OthersTotal.toFixed(2)}</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* ROW 4: FULL-WIDTH BLUE SUMMARY / HISAAB CARD */}
                <div className="rounded-xl bg-blue-600 text-white p-3 shadow-sm flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3 break-inside-avoid">
                  <div className="space-y-1">
                    <h4 className="text-[11px] font-black uppercase tracking-wider text-blue-100">Summary / Hisaab</h4>
                    {activeType === 'TYPE_1' && (
                      <p className="text-[11px] font-semibold text-white">
                        Wage ₹{type1WageTotal.toFixed(2)} {type1MileageBonus >= 0 ? '+' : '−'} Mileage Bonus ₹{Math.abs(type1MileageBonus).toFixed(2)} − Total ADV ₹{totalAdvPaid.toFixed(2)}
                      </p>
                    )}
                    {activeType === 'TYPE_2' && (
                      <p className="text-[11px] font-semibold text-white">
                        Gross ₹{type2Gross.toFixed(2)} − (Driver HSD ₹{type2DriverFuelAmt.toFixed(2)} + FASTag ₹{totalActualFastag.toFixed(2)} + ADV ₹{totalAdvPaid.toFixed(2)} + Others ₹{type2OthersTotal.toFixed(2)})
                      </p>
                    )}
                    {activeType === 'TYPE_3' && (
                      <p className="text-[11px] font-semibold text-white">
                        Trip Salary ₹{type3TripSalary.toFixed(2)} + Pass Exp ₹{type3PassExp.toFixed(2)} − Route Adv ₹{type3RouteAdv.toFixed(2)}
                      </p>
                    )}
                    <p className="text-[9px] text-blue-100/90 italic">
                      [Page 1: Front Summary — Detailed Toll logs, Advance breakdown &amp; Pump receipts follow on Page 2]
                    </p>
                  </div>

                  <div className={`px-4 py-2 rounded-xl border-2 text-right shrink-0 ${
                    isJama ? 'bg-white border-emerald-300 text-slate-900' : 'bg-rose-600 border-rose-200 text-white'
                  }`}>
                    <span className={`block text-[9px] font-black uppercase tracking-wider ${isJama ? 'text-gray-500' : 'text-rose-100'}`}>
                      Net Final Settlement
                    </span>
                    <span className={`text-base font-black whitespace-nowrap ${isJama ? 'text-emerald-700' : 'text-white'}`}>
                      ₹{Math.abs(netFinalSettlement).toFixed(2)} {isJama ? 'JAMA' : 'NAAM'}
                    </span>
                    <span className={`block text-[9px] font-bold ${isJama ? 'text-emerald-600' : 'text-rose-100'}`}>
                      {isJama ? 'Company owes driver' : 'Driver owes company'}
                    </span>
                  </div>
                </div>
              </div>

              {/* ==================== PAGE 2+: DETAILED APPENDIX ==================== */}
              <div className="mt-6 pt-4 border-t-2 border-dashed border-gray-300 print:mt-0 print:pt-0 print:border-none">
                <div className="border-b-2 border-slate-900 pb-2 mb-4 flex justify-between items-end break-inside-avoid">
                  <div>
                    <h2 className="text-base font-black text-slate-900 uppercase">{companyName} — DETAILED LOGS &amp; APPENDIX</h2>
                    <p className="text-[11px] font-semibold text-gray-500">Page 2+: Toll Receipts, Fuel Pump Notes &amp; Full Advance Breakdown</p>
                  </div>
                  <span className="text-sm font-black text-slate-900">{vehicleNo} ({driverDisplay})</span>
                </div>

                {/* 1. Detailed FASTag Toll Deductions Table */}
                <div className="border border-emerald-200 rounded-xl overflow-hidden mb-5 bg-white">
                  <div className="bg-emerald-50 px-3 py-2 border-b border-emerald-200 flex justify-between items-center">
                    <span className="font-bold text-xs text-emerald-900 flex items-center gap-1.5">
                      🚗 FASTag Toll Deductions ({sortedFastagDetails.length} Tolls Recorded)
                    </span>
                    <div className="flex items-center gap-3">
                      <span className="text-[10px] font-black text-emerald-800">Total Toll: ₹{totalActualFastag.toFixed(2)}</span>
                      {sortedFastagDetails.length > 8 && (
                        <button 
                          type="button"
                          onClick={() => setShowAllTolls(!showAllTolls)} 
                          className="text-[10px] font-bold text-emerald-700 hover:text-emerald-900 bg-white border border-emerald-300 px-2 py-0.5 rounded cursor-pointer print:hidden transition"
                        >
                          {showAllTolls ? "Collapse View" : `Expand All (${sortedFastagDetails.length})`}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className={showAllTolls ? "max-h-96 overflow-y-auto print:max-h-none print:overflow-visible" : ""}>
                    <table className="w-full table-fixed text-[11px] text-left">
                      <thead className="bg-emerald-50/50 text-emerald-900 font-bold border-b text-[10px] sticky top-0 print:static">
                        <tr>
                          <th className="p-2 w-[22%]">Transaction Time</th>
                          <th className="p-2 w-[20%]">Accounting Time</th>
                          <th className="p-2 w-[30%]">{isMultiTrip ? 'Toll Plaza (Trip)' : 'Toll Plaza Name'}</th>
                          <th className="p-2 text-right w-[14%]">Amount (₹)</th>
                          <th className="p-2 text-right w-[14%]">Balance (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {sortedFastagDetails.map((f, i) => {
                          const isHiddenOnScreen = !showAllTolls && i >= 8;
                          const amtNum = parseFloat(f.amount || 0);
                          return (
                            <tr key={i} className={`hover:bg-emerald-50/40 transition ${isHiddenOnScreen ? 'hidden print:table-row' : ''}`}>
                              <td className="p-2 text-slate-800 font-semibold break-words">{f.txn_time || formatDate(f.date)}</td>
                              <td className="p-2 text-gray-500 break-words">{f.acct_time || '-'}</td>
                              <td className="p-2 text-slate-800 font-medium break-words">
                                {f.place || 'Toll Plaza'}
                                {isMultiTrip && <span className="text-[10px] text-emerald-700 font-semibold ml-1">({f._tripRef})</span>}
                              </td>
                              <td className={`p-2 text-right font-bold whitespace-nowrap ${amtNum === 0 ? 'text-gray-400' : 'text-emerald-700'}`}>₹{amtNum.toFixed(2)}</td>
                              <td className="p-2 text-right font-medium text-gray-600 whitespace-nowrap">{f.balance !== undefined && f.balance !== null && f.balance !== '' ? `₹${parseFloat(f.balance).toFixed(2)}` : '-'}</td>
                            </tr>
                          );
                        })}
                        {sortedFastagDetails.length === 0 && (
                          <tr><td colSpan="5" className="p-3 text-center text-gray-400 italic">No FASTag tolls recorded</td></tr>
                        )}
                      </tbody>
                      <tfoot className="bg-emerald-50 font-bold border-t border-emerald-200 text-xs">
                        <tr>
                          <td colSpan="3" className="p-2 text-emerald-950 uppercase">Total Actual FASTag Tolls</td>
                          <td className="p-2 text-right text-emerald-950 font-black">₹{totalActualFastag.toFixed(2)}</td>
                          <td></td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>

                {/* 2. Detailed HSD / Fuel Pump Notes & Reasons */}
                <div className="border border-amber-200 rounded-xl overflow-hidden mb-5 bg-white">
                  <div className="bg-amber-50 px-3 py-2 border-b border-amber-200 flex justify-between items-center">
                    <span className="font-bold text-xs text-amber-900">⛽ Detailed HSD / Fuel Pump Receipts ({dieselEntries.length})</span>
                    <span className="text-[10px] font-black text-amber-800">{totalHsdL.toFixed(2)} L • Pump: ₹{totalHsdPumpAmt.toFixed(2)}</span>
                  </div>
                  <table className="w-full table-fixed text-[11px] text-left">
                    <thead className="bg-amber-50/50 text-amber-900 font-bold border-b text-[10px]">
                      <tr>
                        <th className="p-2 w-[20%]">Date / Time</th>
                        <th className="p-2 w-[22%]">Pump / City</th>
                        <th className="p-2 w-[11%] text-right">Qty (L)</th>
                        <th className="p-2 w-[11%] text-right">Rate</th>
                        <th className="p-2 w-[14%] text-right">Amount (₹)</th>
                        <th className="p-2 w-[22%]">Notes / Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {dieselEntries.map((d, i) => {
                        const qty = parseFloat(d.liters || 0);
                        const amt = parseFloat(d.amount || 0);
                        const rate = qty > 0 ? amt / qty : 0;
                        return (
                          <tr key={i}>
                            <td className="p-2 text-gray-700 break-words">{d.txn_time && d.txn_time !== '-' ? d.txn_time : formatRunningSheetDate(d.date)}</td>
                            <td className="p-2 font-semibold text-slate-800 break-words">{d.place || 'Fuel Pump'}</td>
                            <td className="p-2 text-right font-bold text-slate-800">{qty.toFixed(2)}</td>
                            <td className="p-2 text-right text-gray-600">{rate > 0 ? `₹${rate.toFixed(2)}` : '-'}</td>
                            <td className="p-2 text-right font-bold text-amber-800">₹{amt.toFixed(2)}</td>
                            <td className="p-2 text-gray-600 break-words">{d.reason || d.source_file || '-'}</td>
                          </tr>
                        );
                      })}
                      {dieselEntries.length === 0 && (
                        <tr><td colSpan="6" className="p-3 text-center text-gray-400 italic">No diesel pump logs recorded</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* 3. Detailed Advance Breakdown & Road Expense Notes (Full Source/Notes strictly on Page 2+) */}
                {(unifiedAdvances.length > 0 || otherRoadExpenses.length > 0) && (
                  <div className="border border-slate-200 rounded-xl overflow-hidden mb-5 bg-white">
                    <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex justify-between items-center">
                      <span className="font-bold text-xs text-slate-900">🧾 Detailed Advances (Omni / I-Fleet / Driver Adv) &amp; Road Expenses</span>
                    </div>
                    <table className="w-full table-fixed text-[11px] text-left">
                      <thead className="bg-slate-50/70 text-slate-700 font-bold border-b text-[10px]">
                        <tr>
                          <th className="p-2 w-[16%]">Date</th>
                          <th className="p-2 w-[24%]">Source / Category</th>
                          <th className="p-2 w-[44%]">Place / Notes / Reason</th>
                          <th className="p-2 w-[16%] text-right">Amount (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {unifiedAdvances.map((a, i) => (
                          <tr key={`adv-${i}`}>
                            <td className="p-2 text-gray-600">{formatRunningSheetDate(a.date)}</td>
                            <td className="p-2 font-bold text-indigo-700">
                              {a.sourceType}
                              {isMultiTrip && <span className="text-[10px] text-gray-500 font-normal ml-1">({a._tripRef})</span>}
                            </td>
                            <td className="p-2 text-gray-700 break-words">{a.notes || '-'}</td>
                            <td className="p-2 text-right font-bold text-indigo-800">₹{parseFloat(a.amount || 0).toFixed(2)}</td>
                          </tr>
                        ))}
                        {otherRoadExpenses.map((e, i) => (
                          <tr key={`oth-${i}`}>
                            <td className="p-2 text-gray-600">{formatRunningSheetDate(e.date)}</td>
                            <td className="p-2 font-bold text-slate-800">
                              {e.category || 'Expense'}
                              {isMultiTrip && <span className="text-[10px] text-gray-500 font-normal ml-1">({e._tripRef})</span>}
                            </td>
                            <td className="p-2 text-gray-700 break-words">{[e.place, e.reason].filter(Boolean).join(' - ') || '-'}</td>
                            <td className="p-2 text-right font-bold text-slate-900">₹{parseFloat(e.amount || 0).toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* 4. 3-Role Signature Block */}
                <div className="hidden print:flex justify-between mt-12 pt-6 break-inside-avoid">
                  <div className="border-t border-slate-800 w-44 text-center pt-1.5 text-xs font-bold text-slate-800">Driver Signature</div>
                  <div className="border-t border-slate-800 w-44 text-center pt-1.5 text-xs font-bold text-slate-800">Accountant / Manager</div>
                  <div className="border-t border-slate-800 w-44 text-center pt-1.5 text-xs font-bold text-slate-800">Authorized Signatory</div>
                </div>
              </div>

            </div>
          )}
        </div>

        <div className="p-4 border-t bg-white flex justify-end gap-3 print:hidden">
          <button onClick={handlePrint} className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer">
            <Printer className="h-4 w-4" /> Print Running Sheet
          </button>
          <button onClick={onClose} className="px-4 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-100 rounded-xl cursor-pointer">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

// --- CONSOLIDATED TRUCK-WISE RUNNING TRAVEL SHEET MODAL ---
function TravelSheetModal({ isOpen, onClose, trips, assets }) {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTruck, setSelectedTruck] = useState(null);
  const [selectedTripIds, setSelectedTripIds] = useState([]);
  const [tripsForReceipt, setTripsForReceipt] = useState([]);

  useEffect(() => {
    setSelectedTripIds([]);
  }, [selectedTruck, isOpen]);

  if (!isOpen) return null;

  const parsedTrips = (trips || []).map((t) => {
    const km = parseFloat(t.total_km || 0);
    const driverWageAdvance = parseFloat(t.driver_advance || (km * 3.5).toFixed(2));

    let tripRoadCashFloat = 0;
    try {
      const advList = typeof t.advance_details === 'string' ? JSON.parse(t.advance_details || '[]') : (t.advance_details || []);
      if (Array.isArray(advList) && advList.length > 0) {
        tripRoadCashFloat = advList.reduce((sum, a) => sum + parseFloat(a.amount || 0), 0);
      }
    } catch (e) {}
    if (!tripRoadCashFloat) {
      tripRoadCashFloat = parseFloat(t.adv_amt || 0);
    }

    let actualDieselCost = 0;
    let actualDieselLiters = 0;
    try {
      const hisaab = typeof t.driver_hisaab_entries === 'string' ? JSON.parse(t.driver_hisaab_entries || '[]') : (t.driver_hisaab_entries || []);
      const dieselEntries = hisaab.filter(x => x.category === 'Diesel');
      if (dieselEntries.length > 0) {
        actualDieselCost = dieselEntries.reduce((sum, d) => sum + parseFloat(d.amount || 0), 0);
        actualDieselLiters = dieselEntries.reduce((sum, d) => sum + parseFloat(d.liters || 0), 0);
      }
    } catch (e) {
      actualDieselCost = 0;
      actualDieselLiters = 0;
    }

    let actualFastagCost = 0;
    try {
      const ftList = typeof t.fastag_details === 'string' ? JSON.parse(t.fastag_details || '[]') : (t.fastag_details || []);
      if (Array.isArray(ftList) && ftList.length > 0) {
        actualFastagCost = ftList.reduce((sum, f) => sum + parseFloat(f.amount || 0), 0);
      }
    } catch (e) {
      actualFastagCost = 0;
    }

    const actualOperatingOutflow = tripRoadCashFloat + actualDieselCost + actualFastagCost;

    return {
      rawTrip: t,
      trip_id: t.trip_id,
      tracking_number: t.tracking_number,
      vehicle_number: (t.vehicle_number || 'UNKNOWN').toUpperCase().trim(),
      route: `${t.source_city || '-'} → ${t.destination_city || '-'}`,
      date: formatDate(t.trip_start_date),
      driver_wage_advance: driverWageAdvance,
      trip_road_cash_float: tripRoadCashFloat,
      actual_diesel_cost: actualDieselCost,
      actual_diesel_liters: actualDieselLiters,
      actual_fastag_cost: actualFastagCost,
      actual_operating_outflow: actualOperatingOutflow
    };
  });

  const truckMap = {};
  parsedTrips.forEach((pt) => {
    const v = pt.vehicle_number;
    if (!truckMap[v]) {
      truckMap[v] = {
        vehicle_number: v,
        trips: [],
        total_driver_wage_advance: 0,
        total_road_cash_float: 0,
        total_diesel: 0,
        total_fastag: 0,
        total_operating_outflow: 0
      };
    }
    truckMap[v].trips.push(pt);
    truckMap[v].total_driver_wage_advance += pt.driver_wage_advance;
    truckMap[v].total_road_cash_float += pt.trip_road_cash_float;
    truckMap[v].total_diesel += pt.actual_diesel_cost;
    truckMap[v].total_fastag += pt.actual_fastag_cost;
    truckMap[v].total_operating_outflow += pt.actual_operating_outflow;
  });

  const truckList = Object.values(truckMap).sort((a, b) => b.total_operating_outflow - a.total_operating_outflow);
  const filteredTrucks = truckList.filter(trk => trk.vehicle_number.toLowerCase().includes(searchTerm.toLowerCase()));
  const activeTruckData = selectedTruck ? truckMap[selectedTruck] : null;

  const visibleTruckTrips = (activeTruckData?.trips || []).filter(t => {
    if (!searchTerm.trim()) return true;
    const q = searchTerm.toLowerCase();
    return (
      (t.tracking_number || '').toLowerCase().includes(q) ||
      (t.route || '').toLowerCase().includes(q) ||
      (t.date || '').toLowerCase().includes(q)
    );
  });

  const allVisibleSelected = visibleTruckTrips.length > 0 && visibleTruckTrips.every(t => selectedTripIds.includes(t.trip_id));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleTruckTrips.map(t => t.trip_id));
      setSelectedTripIds(prev => prev.filter(id => !visibleSet.has(id)));
    } else {
      const merged = new Set([...selectedTripIds, ...visibleTruckTrips.map(t => t.trip_id)]);
      setSelectedTripIds([...merged]);
    }
  };

  const toggleTripSelection = (tripId) => {
    setSelectedTripIds(prev =>
      prev.includes(tripId) ? prev.filter(id => id !== tripId) : [...prev, tripId]
    );
  };

  const handleGenerateCombined = () => {
    const chosen = (activeTruckData?.trips || [])
      .filter(t => selectedTripIds.includes(t.trip_id))
      .map(t => t.rawTrip);
    if (chosen.length > 0) {
      setTripsForReceipt(chosen);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl max-w-6xl w-full p-6 shadow-2xl relative max-h-[90vh] flex flex-col animate-in fade-in zoom-in-95">
          <div className="flex justify-between items-start border-b pb-4 mb-4">
            <div>
              <div className="flex items-center gap-2">
                {selectedTruck && (
                  <button onClick={() => { setSelectedTruck(null); setSearchTerm(''); }} className="p-1 text-indigo-600 hover:bg-indigo-50 rounded-lg transition cursor-pointer" title="Back to all trucks">
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                )}
                <h3 className="text-xl font-bold text-slate-800 flex items-center gap-2">
                  <Compass className="h-6 w-6 text-indigo-600" />
                  {selectedTruck ? `Vehicle Running Sheet: ${selectedTruck}` : "Consolidated Vehicle Running Sheet"}
                </h3>
              </div>
              <p className="text-xs text-gray-500 mt-0.5">
                {selectedTruck ? "Select one or more trips to generate a combined Running Sheet, or click View for a single trip." : "Truck-wise actual money disbursements."}
              </p>
            </div>
            <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600 rounded cursor-pointer">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="mb-3">
            <input 
              type="text" 
              placeholder={selectedTruck ? "Search trips inside this truck..." : "Search by Truck Number (e.g. RJ14...)"} 
              value={searchTerm} 
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full border border-gray-200 rounded-xl p-2.5 text-xs outline-none focus:ring-2 focus:ring-indigo-100"
            />
          </div>

          {selectedTruck && (
            <div className="mb-3 bg-indigo-50/80 border border-indigo-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 sticky top-0 z-10">
              <div className="text-xs font-semibold text-indigo-900">
                <span className="font-black">{selectedTripIds.length}</span> of {visibleTruckTrips.length} trips selected for <span className="font-black">{selectedTruck}</span>
              </div>
              <div className="flex items-center gap-2">
                {selectedTripIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedTripIds([])}
                    className="px-3 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100 rounded-lg transition cursor-pointer"
                  >
                    Clear Selection
                  </button>
                )}
                <button
                  type="button"
                  disabled={selectedTripIds.length === 0}
                  onClick={handleGenerateCombined}
                  className="bg-indigo-600 hover:bg-indigo-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition shadow-sm cursor-pointer"
                >
                  <Receipt className="h-4 w-4" />
                  Generate Combined Running Sheet ({selectedTripIds.length} {selectedTripIds.length === 1 ? 'Trip' : 'Trips'} Selected)
                </button>
              </div>
            </div>
          )}

          {!selectedTruck ? (
            <div className="flex-1 overflow-x-auto overflow-y-auto border border-gray-200 rounded-xl mb-4">
              <table className="w-full text-xs text-left whitespace-nowrap min-w-[850px]">
                <thead className="bg-slate-100 text-slate-700 font-bold border-b border-gray-200 uppercase tracking-wider sticky top-0">
                  <tr>
                    <th className="p-3">Vehicle Number</th>
                    <th className="p-3 text-center">Trips Made</th>
                    <th className="p-3 text-right text-blue-700">Driver Wage Adv (₹3.5/km)</th>
                    <th className="p-3 text-right text-indigo-700">Trip Road Cash Float (₹)</th>
                    <th className="p-3 text-right text-amber-700">Actual Diesel Spent (₹)</th>
                    <th className="p-3 text-right text-emerald-700">Actual FASTag Spent (₹)</th>
                    <th className="p-3 text-right text-slate-900 bg-slate-200/50">Operating Outflow (₹)</th>
                    <th className="p-3 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredTrucks.map((trk) => (
                    <tr key={trk.vehicle_number} onClick={() => { setSelectedTruck(trk.vehicle_number); setSearchTerm(''); }} className="hover:bg-indigo-50/50 cursor-pointer transition group">
                      <td className="p-3 font-black text-slate-900 text-sm group-hover:text-indigo-600 transition">{trk.vehicle_number}</td>
                      <td className="p-3 text-center font-bold text-gray-600">
                        <span className="bg-slate-100 group-hover:bg-indigo-100 text-slate-700 group-hover:text-indigo-800 px-2.5 py-1 rounded-full text-[11px]">
                          {trk.trips.length} {trk.trips.length === 1 ? 'Trip' : 'Trips'}
                        </span>
                      </td>
                      <td className="p-3 text-right font-bold text-blue-700">₹{trk.total_driver_wage_advance.toFixed(2)}</td>
                      <td className="p-3 text-right font-bold text-indigo-700">₹{trk.total_road_cash_float.toFixed(2)}</td>
                      <td className="p-3 text-right font-bold text-amber-700">₹{trk.total_diesel.toFixed(2)}</td>
                      <td className="p-3 text-right font-bold text-emerald-700">₹{trk.total_fastag.toFixed(2)}</td>
                      <td className="p-3 text-right font-black text-slate-900 bg-slate-200/50">₹{trk.total_operating_outflow.toFixed(2)}</td>
                      <td className="p-3 text-center">
                        <span className="text-xs font-bold text-indigo-600 group-hover:underline flex items-center justify-center gap-1">
                          View Trips <ArrowRight className="h-3 w-3" />
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="flex-1 overflow-x-auto overflow-y-auto border border-gray-200 rounded-xl mb-4 flex flex-col">
              <table className="w-full text-xs text-left whitespace-nowrap min-w-[940px]">
                <thead className="bg-slate-100 text-slate-700 font-bold border-b border-gray-200 uppercase tracking-wider sticky top-0">
                  <tr>
                    <th className="p-3 w-10 text-center">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAll}
                        title="Select All / Deselect All"
                        className="h-4 w-4 rounded border-gray-300 text-indigo-600 cursor-pointer"
                      />
                    </th>
                    <th className="p-3">Tracking / Route</th>
                    <th className="p-3">Date</th>
                    <th className="p-3 text-right text-blue-700">Driver Wage Adv (₹3.5/km)</th>
                    <th className="p-3 text-right text-indigo-700">Trip Road Float (₹)</th>
                    <th className="p-3 text-right text-amber-700">Actual Diesel (₹)</th>
                    <th className="p-3 text-right text-emerald-700">Actual FASTag (₹)</th>
                    <th className="p-3 text-right text-slate-900 bg-slate-200/50">Operating Outflow (₹)</th>
                    <th className="p-3 text-center">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {visibleTruckTrips.map((t) => {
                    const isChecked = selectedTripIds.includes(t.trip_id);
                    return (
                      <tr key={t.trip_id} className={`transition ${isChecked ? 'bg-indigo-50/60' : 'hover:bg-slate-50'}`}>
                        <td className="p-3 text-center">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleTripSelection(t.trip_id)}
                            className="h-4 w-4 rounded border-gray-300 text-indigo-600 cursor-pointer"
                          />
                        </td>
                        <td className="p-3">
                          <button onClick={() => setTripsForReceipt([t.rawTrip])} className="font-bold text-blue-600 hover:underline cursor-pointer">
                            {t.tracking_number}
                          </button>
                          <span className="text-[11px] text-gray-500 block">{t.route}</span>
                        </td>
                        <td className="p-3 text-gray-600">{t.date}</td>
                        <td className="p-3 text-right font-bold text-blue-700">₹{t.driver_wage_advance.toFixed(2)}</td>
                        <td className="p-3 text-right font-bold text-indigo-700">₹{t.trip_road_cash_float.toFixed(2)}</td>
                        <td className="p-3 text-right font-bold text-amber-700">₹{t.actual_diesel_cost.toFixed(2)}</td>
                        <td className="p-3 text-right font-bold text-emerald-700">₹{t.actual_fastag_cost.toFixed(2)}</td>
                        <td className="p-3 text-right font-black text-slate-900 bg-slate-200/50">₹{t.actual_operating_outflow.toFixed(2)}</td>
                        <td className="p-3 text-center">
                          <button onClick={() => setTripsForReceipt([t.rawTrip])} className="bg-slate-100 hover:bg-slate-200 text-slate-700 px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer">
                            View
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex justify-between items-center border-t pt-3">
            {selectedTruck ? (
              <button onClick={() => { setSelectedTruck(null); setSearchTerm(''); }} className="text-xs font-bold text-indigo-600 flex items-center gap-1.5 cursor-pointer">
                <ArrowLeft className="h-4 w-4" /> Back to Truck Directory
              </button>
            ) : <span />}
            <button onClick={onClose} className="px-5 py-2 text-xs font-bold text-gray-600 hover:bg-gray-100 rounded-xl cursor-pointer">Close</button>
          </div>
        </div>
      </div>

      <ReadOnlyReceiptModal 
        isOpen={tripsForReceipt.length > 0} 
        onClose={() => setTripsForReceipt([])}
        selectedTrips={tripsForReceipt}
        assetFallback={(assets || []).find(a => (a.vehicle_number || '').toUpperCase().trim() === (tripsForReceipt[0]?.vehicle_number || '').toUpperCase().trim())}
      />
    </>
  );
}

// --- MAIN DASHBOARD PAGE ---
function Dashboard() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showReconcileModal, setShowReconcileModal] = useState(false);
  const [showTravelSheetModal, setShowTravelSheetModal] = useState(false);

  // 🌟 Download Progress & Status States
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStatusText, setExportStatusText] = useState('');

  const [stats, setStats] = useState({ 
    activeTrucks: 0, 
    availableTrucks: 0, 
    totalDrivers: 0, 
    inactiveDrivers: 0,
    activeTrips: 0, 
    pendingPods: 0 
  });
  const [allTripsList, setAllTripsList] = useState([]);
  const [allAssets, setAllAssets] = useState([]);
  const [recentTrips, setRecentTrips] = useState([]);
  const [expiringDrivers, setExpiringDrivers] = useState([]);

  const getTodayLocalISO = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };
  const todayISO = getTodayLocalISO();
  const monthStartISO = `${todayISO.slice(0, 8)}01`;

  // Morning Sheet Date & Truck Selection (remembered in localStorage)
  const MORNING_TRUCKS_STORAGE_KEY = 'jfc_morning_sheet_selected_trucks';
  const [morningSheetDate, setMorningSheetDate] = useState(todayISO);
  const [morningTruckDropdownOpen, setMorningTruckDropdownOpen] = useState(false);
  const [morningTruckSearch, setMorningTruckSearch] = useState('');
  const [morningSelectedTrucks, setMorningSelectedTrucks] = useState(() => {
    try {
      const saved = localStorage.getItem('jfc_morning_sheet_selected_trucks');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return null;
  });

  // Date Filtering States
  const [exportType, setExportType] = useState('detailed'); // 'detailed' = Orange, 'finance_ledger' = Blue, 'vehicle_xlsx' = Per-Vehicle XLSX
  const [customStatus, setCustomStatus] = useState('All');
  const [dateFilterMode, setDateFilterMode] = useState('range');
  const [filterStartDate, setFilterStartDate] = useState(monthStartISO);
  const [filterEndDate, setFilterEndDate] = useState(todayISO);
  const [filterSingleDate, setFilterSingleDate] = useState(todayISO);
  const [filterMonth, setFilterMonth] = useState(todayISO.slice(0, 7));
  const [xlsxVehicleNo, setXlsxVehicleNo] = useState('ALL');
  const [xlsxUseLast4, setXlsxUseLast4] = useState(true);
  const [xlsxIncludeExtraCols, setXlsxIncludeExtraCols] = useState(false);
  const [xlsxAllDates, setXlsxAllDates] = useState(true);
  const [blueXlsxHsdRate, setBlueXlsxHsdRate] = useState('99');
  const [blueXlsxStatus, setBlueXlsxStatus] = useState('active');
  const [blueXlsxStartDate, setBlueXlsxStartDate] = useState('');
  const [blueXlsxEndDate, setBlueXlsxEndDate] = useState(todayISO);

  useEffect(() => { 
    fetchDashboardData(); 
  }, []);

  const normalizeTruckPlate = (vn) => String(vn || '').replace(/[\s-]/g, '').toUpperCase();
  const getLast4Plate = (vn) => {
    const digits = String(vn || '').replace(/\D/g, '');
    return digits.length >= 4 ? digits.slice(-4) : String(vn || '').trim();
  };

  const updateMorningSelectedTrucks = (nextList) => {
    setMorningSelectedTrucks(nextList);
    try {
      localStorage.setItem(MORNING_TRUCKS_STORAGE_KEY, JSON.stringify(nextList));
    } catch {}
  };

  const fetchDashboardData = async () => {
    try {
      const [assetsRes, driversRes, activeTripsRes, allTripsRes, expiringRes] = await Promise.all([
        axios.get(`${API_BASE}/assets`).catch(() => ({ data: [] })),
        axios.get(`${API_BASE}/drivers`).catch(() => ({ data: [] })),
        axios.get(`${API_BASE}/trips/active`).catch(() => ({ data: [] })),
        axios.get(`${API_BASE}/trips/all`).catch(() => ({ data: [] })),
        axios.get(`${API_BASE}/drivers/expiring-licenses`).catch(() => ({ data: [] }))
      ]);

      const assets = Array.isArray(assetsRes.data) ? assetsRes.data : [];
      const drivers = Array.isArray(driversRes.data) ? driversRes.data : [];
      const activeTrips = Array.isArray(activeTripsRes.data) ? activeTripsRes.data : [];
      const allTrips = Array.isArray(allTripsRes.data) ? allTripsRes.data : [];

      setAllAssets(assets);
      setMorningSelectedTrucks(prev => {
        if (prev !== null) return prev;
        return assets.map(a => normalizeTruckPlate(a.vehicle_number)).filter(Boolean);
      });

      const activeDriversList = drivers.filter(
        d => d?.is_active !== false && String(d?.status || 'Active').trim().toLowerCase() !== 'inactive'
      );
      const activeExpiringList = (Array.isArray(expiringRes.data) ? expiringRes.data : []).filter(
        e => e?.is_active !== false && String(e?.driver_status || 'Active').trim().toLowerCase() !== 'inactive'
      );

      setStats({ 
        activeTrucks: assets.filter(a => a.current_status === 'In-Transit').length, 
        availableTrucks: assets.filter(a => a.current_status === 'Available').length, 
        totalDrivers: activeDriversList.length, 
        inactiveDrivers: Math.max(0, drivers.length - activeDriversList.length),
        activeTrips: activeTrips.length, 
        pendingPods: activeTrips.filter(t => t.pod_status === 'Pending' || !t.pod_status).length 
      });
      setAllTripsList(allTrips);
      setRecentTrips([...activeTrips].reverse().slice(0, 5));
      setExpiringDrivers(activeExpiringList);
    } catch (e) { 
      console.error("Dashboard fetch error:", e); 
    } finally { 
      setLoading(false); 
    }
  };

  const applyDateAndStatusFilters = (trips, active, history) => {
    let target = trips;
    if (customStatus === 'Active') target = active;
    if (customStatus === 'Completed') target = history;

    if (dateFilterMode === 'range' && filterStartDate && filterEndDate) {
      target = target.filter(t => {
        const d = (t.trip_start_date || '').slice(0, 10);
        return d >= filterStartDate && d <= filterEndDate;
      });
    } else if (dateFilterMode === 'single' && filterSingleDate) {
      target = target.filter(t => (t.trip_start_date || '').slice(0, 10) === filterSingleDate);
    } else if (dateFilterMode === 'month' && filterMonth) {
      target = target.filter(t => (t.trip_start_date || '').slice(0, 7) === filterMonth);
    }
    return target;
  };

  const generateReport = async () => {
    setLoading(true);
    setExportProgress(15);
    setExportStatusText(
      exportType === 'vehicle_xlsx'
        ? "Fetching vehicle freight records & building Excel workbook..."
        : exportType === 'blue_xlsx'
          ? "Fetching trips & building Split Blue Finance Excel..."
          : "Fetching trip records from database..."
    );

    try {
      if (exportType === 'blue_xlsx') {
        const repDate = blueXlsxEndDate || todayISO;
        const params = {
          status: blueXlsxStatus || 'active',
          report_date: repDate,
          hsd_rate: parseFloat(blueXlsxHsdRate) || 99,
          include_taabi: true,
          adv_balance: 0,
          hsd_balance: 0,
          a_balance: 0,
          id_balance: 0
        };
        if (blueXlsxStartDate) params.start_date = blueXlsxStartDate;
        if (blueXlsxEndDate) params.end_date = blueXlsxEndDate;

        setExportProgress(55);
        const res = await axios.get(`${API_BASE}/export/blue-finance-xlsx`, {
          params,
          responseType: 'blob'
        });

        setExportProgress(90);
        setExportStatusText("Downloading Blue Finance .xlsx workbook...");

        const cd = res.headers?.['content-disposition'] || '';
        const fnameMatch = cd.match(/filename="?([^"]+)"?/i);
        const repParts = String(repDate).split('-');
        const repDmyTag = repParts.length === 3 ? `${repParts[2]}-${repParts[1]}-${repParts[0]}` : todayISO;
        const statusTag = String(blueXlsxStatus || 'active').toUpperCase();
        const dateSegment = (blueXlsxStartDate || blueXlsxEndDate)
          ? `${blueXlsxStartDate || 'ALL'}_to_${blueXlsxEndDate || repDate}`
          : repDmyTag;
        const downloadName = fnameMatch?.[1] || `Blue_Finance_${statusTag}_${dateSegment}.xlsx`;

        const blob = new Blob([res.data], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = downloadName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);

        setExportProgress(100);
        setTimeout(() => {
          setShowExportModal(false);
          setExportProgress(0);
          setExportStatusText('');
        }, 700);
        return;
      }

      if (exportType === 'vehicle_xlsx') {
        const params = {
          status: customStatus.toLowerCase(),
          include_extra_cols: xlsxIncludeExtraCols,
          use_last4_vehicle: xlsxUseLast4
        };
        if (xlsxVehicleNo && xlsxVehicleNo !== 'ALL') {
          params.vehicle_no = xlsxVehicleNo;
        }
        if (!xlsxAllDates) {
          if (filterStartDate) params.start_date = filterStartDate;
          if (filterEndDate) params.end_date = filterEndDate;
        }

        setExportProgress(55);
        const res = await axios.get(`${API_BASE}/export/vehicle-ledger-xlsx`, {
          params,
          responseType: 'blob'
        });

        setExportProgress(90);
        setExportStatusText("Downloading .xlsx workbook...");

        const cd = res.headers?.['content-disposition'] || '';
        const fnameMatch = cd.match(/filename="?([^"]+)"?/i);
        const vehTag = xlsxVehicleNo === 'ALL' ? 'ALL_VEHICLES' : normalizeTruckPlate(xlsxVehicleNo);
        const dateTag = !xlsxAllDates && (filterStartDate || filterEndDate)
          ? `${filterStartDate || 'ALL'}_to_${filterEndDate || 'ALL'}`
          : todayISO;
        const downloadName = fnameMatch?.[1] || `Vehicle_Freight_Ledger_${vehTag}_${dateTag}.xlsx`;

        const blob = new Blob([res.data], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = downloadName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);

        setExportProgress(100);
        setTimeout(() => {
          setShowExportModal(false);
          setExportProgress(0);
          setExportStatusText('');
        }, 700);
        return;
      }

      const [activeRes, historyRes, assetsRes] = await Promise.all([
        axios.get(`${API_BASE}/trips/active`),
        axios.get(`${API_BASE}/trips/history`),
        axios.get(`${API_BASE}/assets`)
      ]);

      setExportProgress(40);
      setExportStatusText("Matching trips and filtering date range...");

      const active = activeRes.data || [];
      const history = historyRes.data || [];
      const assets = assetsRes.data || [];
      const allTrips = [...active, ...history].map(trip => {
        const asset = assets.find(a => a.vehicle_number === trip.vehicle_number);
        return { ...trip, driver_name: asset?.driver_name || 'Unknown', mileage: asset?.mileage || 5.5 };
      });
      
      const targetTrips = applyDateAndStatusFilters(allTrips, active, history);
      if (exportType !== 'morning_sheet' && targetTrips.length === 0) {
        alert("No trips found for the selected period!");
        setLoading(false);
        setExportProgress(0);
        setExportStatusText('');
        return;
      }

      setExportProgress(65);
      setExportStatusText(
        exportType === 'morning_sheet'
          ? `Compiling Morning Location Sheet for ${assets.length} vehicles...`
          : `Compiling ${targetTrips.length} rows for ${exportType === 'detailed' ? 'Orange Sheet' : 'Blue Sheet'}...`
      );

      let taabiData = {};
      let taabiFuelV3 = {};
      try { 
        taabiData = (await axios.get(`${API_BASE}/taabi/bulk`)).data || {}; 
        taabiFuelV3 = (await axios.get(`${API_BASE}/taabi/bulk-fuel-active`)).data || {};
      } catch (e) {}

      let csvData = [];
      const dateSuffix = dateFilterMode === 'range' ? `${filterStartDate}_to_${filterEndDate}` : (filterSingleDate || filterMonth || 'all');
      let filename = `Report_${exportType}_${dateSuffix}.csv`;

      const findTaabiMatch = (mapObj, vn) => {
        if (!mapObj || !vn) return {};
        const clean = normalizeTruckPlate(vn);
        if (mapObj[clean]) return mapObj[clean];
        const last4 = getLast4Plate(vn);
        const matchedKey = Object.keys(mapObj).find(k => getLast4Plate(k) === last4);
        return matchedKey ? mapObj[matchedKey] : {};
      };

      const isReadableLocation = (loc) => Boolean(loc && loc !== 'Location Unavailable' && !String(loc).startsWith('Lat:'));

      if (exportType === 'morning_sheet') {
        const targetMorningDate = morningSheetDate || todayISO;
        const isTodaySheet = targetMorningDate === todayISO;
        filename = `Morning_Location_Sheet_${targetMorningDate}.csv`;

        const selectedSet = Array.isArray(morningSelectedTrucks)
          ? new Set(morningSelectedTrucks.map(normalizeTruckPlate))
          : null;

        if (selectedSet && selectedSet.size === 0) {
          alert("Please select at least one truck from the dropdown for the Morning Location Sheet.");
          setLoading(false);
          setExportProgress(0);
          setExportStatusText('');
          return;
        }

        const sortedAssets = [...assets]
          .filter(a => !selectedSet || selectedSet.has(normalizeTruckPlate(a.vehicle_number)))
          .sort((a, b) => getLast4Plate(a.vehicle_number).localeCompare(getLast4Plate(b.vehicle_number)));

        const allCombinedTrips = [...active, ...history];

        csvData = sortedAssets.map(asset => {
          const cleanVN = normalizeTruckPlate(asset.vehicle_number);
          const last4 = getLast4Plate(asset.vehicle_number);
          const matchVehicle = (t) => {
            const tClean = normalizeTruckPlate(t.vehicle_number);
            return tClean === cleanVN || (last4.length === 4 && getLast4Plate(tClean) === last4);
          };

          const activeTrip = isTodaySheet
            ? active.find(matchVehicle)
            : allCombinedTrips
                .filter(matchVehicle)
                .filter(t => {
                  const sDate = String(t.trip_start_date || '').slice(0, 10);
                  const eDate = String(t.actual_delivery_date || '').slice(0, 10);
                  return sDate && sDate <= targetMorningDate && (!eDate || eDate >= targetMorningDate);
                })
                .sort((a, b) => (b.trip_id || 0) - (a.trip_id || 0))[0];

          const latestHistoryTrip = !activeTrip
            ? [...history]
                .filter(matchVehicle)
                .filter(t => isTodaySheet || String(t.actual_delivery_date || t.trip_start_date || '').slice(0, 10) <= targetMorningDate)
                .sort((a, b) => {
                  const da = new Date(a.actual_delivery_date || a.trip_start_date || 0).getTime();
                  const db = new Date(b.actual_delivery_date || b.trip_start_date || 0).getTime();
                  return db !== da ? db - da : (b.trip_id || 0) - (a.trip_id || 0);
                })[0]
            : null;
          const tData = findTaabiMatch(taabiData, asset.vehicle_number);
          const fData = findTaabiMatch(taabiFuelV3, asset.vehicle_number);

          const gpsLoc = isTodaySheet && isReadableLocation(tData.location) ? tData.location : '';

          const mLocation = activeTrip
            ? (activeTrip.location_source === 'GPS' && isReadableLocation(activeTrip.tracking_location)
                ? activeTrip.tracking_location
                : (gpsLoc || (isReadableLocation(activeTrip.tracking_location) ? activeTrip.tracking_location : '') || activeTrip.source_city || ''))
            : (gpsLoc || (isReadableLocation(latestHistoryTrip?.tracking_location) ? latestHistoryTrip.tracking_location : '') || latestHistoryTrip?.destination_city || '');

          const status = activeTrip
            ? (activeTrip.tracking_status || 'RUNNING')
            : (latestHistoryTrip?.tracking_status || (asset.status && asset.status !== 'Available' ? asset.status.toUpperCase() : 'WAIT FOR LOAD'));

          return {
            'V NO': last4 || asset.vehicle_number || '-',
            'TAG': activeTrip?.owner_name || asset.owner_name || '',
            'LOADING DATE': activeTrip?.trip_start_date ? formatDate(activeTrip.trip_start_date) : '',
            'PARTY': activeTrip?.party_name || '',
            'FROM': activeTrip?.source_city || '',
            'TO': activeTrip?.destination_city || '',
            'M LOCATION': mLocation,
            'STATUS': status,
            'YSD KMS': (isTodaySheet && fData.yesterday_distance && Number(fData.yesterday_distance) > 0)
              ? fData.yesterday_distance
              : (activeTrip?.yesterday_km || latestHistoryTrip?.yesterday_km || ''),
            'REASON': activeTrip?.tracking_reason || activeTrip?.trip_remarks || latestHistoryTrip?.tracking_reason || ''
          };
        });
      }

      else if (exportType === 'finance_ledger') {
        filename = `Finance_Ledger_BLUE_${dateSuffix}.csv`;
        const isLoadingTrip = (trip) => {
          if (trip.actual_delivery_date) return false;
          const startIso = trip.trip_start_date ? String(trip.trip_start_date).slice(0, 10) : '';
          const statusUp = String(trip.tracking_status || '').toUpperCase();
          return Boolean(startIso && startIso >= todayISO) || statusUp.includes('LOADING');
        };
        const runningTripsList = targetTrips.filter(t => !isLoadingTrip(t));
        const loadingTripsList = targetTrips.filter(t => isLoadingTrip(t));

        const buildBlueCsvRow = (trip, srNum, rowNum) => {
          const tData = findTaabiMatch(taabiData, trip.vehicle_number);
          const fData = findTaabiMatch(taabiFuelV3, trip.vehicle_number);
          const km = parseFloat(trip.total_km) || 0;
          const mileage = parseFloat(trip.mileage) || 5.5;
          const dieselNeeded = km > 0 ? parseFloat((km / mileage).toFixed(2)) : 0;
          const fuelLevel = typeof tData === 'object' ? tData.fuel : tData;
          const parsedFuelLevel = parseFloat(fuelLevel);
          const remainingTank = !isNaN(parsedFuelLevel) && parsedFuelLevel >= 0 ? parsedFuelLevel : 0;

          const autoRoundOff = roundNearest500(km * 3.5);
          const hasBackendAdvPaid =
            trip.driver_adv_paid !== undefined &&
            trip.driver_adv_paid !== null &&
            trip.driver_adv_paid !== '';
          const parsedHisaabAdv = computeDriverAdvPaidFromHisaab(trip.driver_hisaab_entries);
          let advPaidVal = 0;
          if (hasBackendAdvPaid) {
            advPaidVal = parseFloat(trip.driver_adv_paid) || 0;
          } else if (parsedHisaabAdv > 0) {
            advPaidVal = parsedHisaabAdv;
          } else if (trip.driver_paid) {
            advPaidVal = autoRoundOff;
          }

          const apiLocation = isReadableLocation(tData.location) ? tData.location : (trip.source_city || '-');
          const finalLocation = isReadableLocation(trip.tracking_location) ? trip.tracking_location : apiLocation;
          const finalStatus = trip.tracking_status || 'RUNNING';

          const rowObj = {
            'SR': srNum,
            'VEH': trip.vehicle_number || '-',
            'LOADING DATE': trip.trip_start_date ? String(trip.trip_start_date).slice(0, 10) : '-',
            'PARTY': trip.party_name || '-',
            'FROM': trip.source_city || '-',
            'TO': trip.destination_city || '-',
            'TOTAL KMS': km,
            'M LOCATION': finalLocation,
            'STATUS': finalStatus,
            'YSD KMS': (fData.yesterday_distance && Number(fData.yesterday_distance) > 0)
              ? fData.yesterday_distance
              : (trip.yesterday_km || ''),
            'adv': '',
            'ADV ROUND OFF': '',
            'Adv paid': advPaidVal,
            'Adv pending': '',
            'HSD': fData.fuelConsumed || dieselNeeded,
            'ALLOUN D HSD': '',
            'HSD IN TANK': '',
            'HSD Issued': fData.refuelVolume || '',
            'HSD pending': fData.pilfregeVolume > 0 ? `THEFT: ${fData.pilfregeVolume}` : '',
            'ICICI': '',
            'idfc': '',
            'AXIS': '',
            'EWAY BILL & DATE': formatEwayBillAndExpiry(trip.eway_bill, trip.eway_bill_expiry)
          };

          const cols = Object.keys(rowObj);
          const colOf = (name) => {
            const idx0 = cols.indexOf(name);
            return idx0 >= 0 ? colLetter(idx0) : '';
          };
          const kmCol = colOf('TOTAL KMS');
          const advCol = colOf('adv');
          const roundOffCol = colOf('ADV ROUND OFF');
          const advPaidCol = colOf('Adv paid');

          rowObj['adv'] = '=IF(' + kmCol + rowNum + '="","",' + kmCol + rowNum + '*3.5)';
          rowObj['ADV ROUND OFF'] = '=IF(' + kmCol + rowNum + '="","",ROUND(' + advCol + rowNum + '/500,0)*500)';
          rowObj['Adv paid'] = advPaidVal;
          rowObj['Adv pending'] = '=IF(' + kmCol + rowNum + '="","",' + roundOffCol + rowNum + '-' + advPaidCol + rowNum + ')';
          rowObj['ALLOUN D HSD'] = '=IF(' + kmCol + rowNum + '="","",ROUND(' + kmCol + rowNum + '/5.5,2))';
          rowObj['HSD IN TANK'] = trip.actual_delivery_date
            ? 'Complete'
            : '=IF(' + kmCol + rowNum + '="","",IF(' + kmCol + rowNum + '=0,0,ROUND((' + kmCol + rowNum + '/5.5)+50-' + remainingTank + ',2)))';

          return rowObj;
        };

        csvData = [];
        let sampleTemplateRow = null;
        if (runningTripsList.length > 0) {
          runningTripsList.forEach((trip, idx) => {
            const rObj = buildBlueCsvRow(trip, idx + 1, csvData.length + 2);
            if (!sampleTemplateRow) sampleTemplateRow = rObj;
            csvData.push(rObj);
          });
        }
        if (loadingTripsList.length > 0) {
          if (runningTripsList.length > 0 && sampleTemplateRow) {
            const blankRow = {};
            const sectionRow = {};
            Object.keys(sampleTemplateRow).forEach((k) => {
              blankRow[k] = '';
              sectionRow[k] = k === 'VEH' ? 'LOADING' : '';
            });
            csvData.push(blankRow);
            csvData.push(sectionRow);
          }
          loadingTripsList.forEach((trip, idx) => {
            const rObj = buildBlueCsvRow(trip, idx + 1, csvData.length + 2);
            if (!sampleTemplateRow) sampleTemplateRow = rObj;
            csvData.push(rObj);
          });
        }

        if (csvData.length > 0 && sampleTemplateRow) {
          const firstCols = Object.keys(sampleTemplateRow);
          const firstColOf = (name) => {
            const idx0 = firstCols.indexOf(name);
            return idx0 >= 0 ? colLetter(idx0) : '';
          };
          const lastDataRow = csvData.length + 1;
          const totalRowNum = csvData.length + 2;
          const sumCols = {};
          ['TOTAL KMS', 'adv', 'ADV ROUND OFF', 'Adv paid', 'ALLOUN D HSD'].forEach((colName) => {
            const letter = firstColOf(colName);
            if (letter) sumCols[colName] = letter;
          });
          const totalRow = buildTotalRow(sampleTemplateRow, 'VEH', sumCols, lastDataRow);
          const roundOffCol = firstColOf('ADV ROUND OFF');
          const advPaidCol = firstColOf('Adv paid');
          if (roundOffCol && advPaidCol && Object.prototype.hasOwnProperty.call(totalRow, 'Adv pending')) {
            totalRow['Adv pending'] = `=${roundOffCol}${totalRowNum}-${advPaidCol}${totalRowNum}`;
          }
          csvData.push(totalRow);
        }
      }

      else if (exportType === 'detailed') {
        filename = `Detailed_Ledger_ORANGE_${dateSuffix}.csv`;
        csvData = targetTrips.map((trip, idx) => {
          const rowNum = idx + 2;
          const freight = parseFloat(trip.freight_amount) || 0;
          const loading = parseFloat(trip.loading_charge) || 0;
          const holding = parseFloat(trip.holding_charge) || 0;
          const gst = parseFloat(trip.gst) || 0;
          const totalAdvances = parseFloat(trip.adv_amt || 0);
          const tds = parseFloat(trip.tds) || 0;
          const extraDeduction = parseFloat(trip.extra_deduction) || 0;

          let advDate = '-';
          let advCell = 0;
          try {
            const advList = typeof trip.advance_details === 'string' ? JSON.parse(trip.advance_details || '[]') : (trip.advance_details || []);
            const validAdvs = advList.filter(a => parseFloat(a.amount || 0) > 0);
            if (validAdvs.length > 1) {
              advCell = `=${validAdvs.map(a => parseFloat(a.amount)).join('+')}`;
              advDate = validAdvs.map(a => formatDateShort(a.date)).filter(Boolean).join(', ');
            } else if (validAdvs.length === 1) {
              advCell = parseFloat(validAdvs[0].amount);
              advDate = validAdvs.map(a => formatDateShort(a.date)).filter(Boolean).join(', ');
            } else if (totalAdvances > 0) {
              advCell = totalAdvances;
            }
          } catch (e) {}

          const ewayStr = formatEwayBillAndExpiry(trip.eway_bill, trip.eway_bill_expiry);

          return {
            'DATE': trip.trip_start_date ? String(trip.trip_start_date).slice(0, 10) : '-',
            'FROM': trip.source_city || '-',
            'TO': trip.destination_city || '-',
            'VEHICLE NO': trip.vehicle_number || '-',
            'PARTY': trip.party_name || '-',
            'OWNER NAME': trip.owner_name || '-',
            'FREIGHT': freight,
            'UNLOADING': loading,
            'HOLDING': holding,
            'GST': gst,
            'TOTAL FREIGHT': `=N(G${rowNum})+N(H${rowNum})+N(I${rowNum})+N(J${rowNum})`,
            'ADVANCE': advCell,
            'ADVANCE DATE': advDate,
            'TDS': tds,
            '200 ': extraDeduction,
            'BALANCE': trip.amount_cleared ? 0 : `=MAX(0,N(K${rowNum})-N(L${rowNum})-N(N${rowNum})-N(O${rowNum}))`,
            'POD RECEIVED DATE': trip.pod_received_client_date ? formatDate(trip.pod_received_client_date) : '-',
            'GTA': trip.gta_name || '-',
            'L R NO.': trip.lr_no || '-',
            'EWAY BILL & DATE': ewayStr
          };
        });
        if (csvData.length > 0) {
          csvData.push(
            buildTotalRow(
              csvData[0],
              'PARTY',
              {
                'FREIGHT': 'G',
                'UNLOADING': 'H',
                'HOLDING': 'I',
                'GST': 'J',
                'TOTAL FREIGHT': 'K',
                'ADVANCE': 'L',
                'TDS': 'N',
                '200 ': 'O',
                'BALANCE': 'P'
              },
              csvData.length + 1
            )
          );
        }
      }

      else if (exportType === 'today') {
        filename = `Activity_Summary_${dateSuffix}.csv`;
        csvData = targetTrips.map((trip, idx) => ({
          'SR': idx + 1,
          'VEHICLE': trip.vehicle_number || '-',
          'LAUNCH DATE': formatDate(trip.trip_start_date),
          'REPORTED DATE': formatDate(trip.reported_date),
          'UNLOAD DATE': formatDate(trip.unloading_date),
          'DELIVERY DATE': formatDate(trip.actual_delivery_date),
          'FROM': trip.source_city || '-',
          'TO': trip.destination_city || '-',
          'PARTY': trip.party_name || '-',
          'FREIGHT': parseFloat(trip.freight_amount) || 0,
          'STATUS': trip.actual_delivery_date ? 'Completed' : (trip.tracking_status || 'Ongoing'),
          'LOCATION': trip.tracking_location || trip.source_city || '-',
          'EWAY BILL & DATE': formatEwayBillAndExpiry(trip.eway_bill, trip.eway_bill_expiry)
        }));
        if (csvData.length > 0) {
          csvData.push(buildTotalRow(csvData[0], 'PARTY', { 'FREIGHT': 'J' }, csvData.length + 1));
        }
      }

      else if (exportType === 'party') {
        filename = `Client_Master_Ledger_${dateSuffix}.csv`;
        const partyMap = {};
        targetTrips.forEach(trip => {
          const pName = trip.party_name || 'UNKNOWN PARTY';
          if (!partyMap[pName]) partyMap[pName] = { total: 0, active: 0, completed: 0, pendingRs: 0, totalFreight: 0 };
          partyMap[pName].total += 1;
          partyMap[pName].totalFreight += parseFloat(trip.freight_amount || 0);
          partyMap[pName].pendingRs += parseFloat(trip.balance_payment || 0);
          if (trip.actual_delivery_date) partyMap[pName].completed += 1;
          else partyMap[pName].active += 1;
        });

        csvData = Object.keys(partyMap).map((key, idx) => {
          const rowNum = idx + 2;
          return {
            'Client / Party Name': key,
            'Total Trips Managed': partyMap[key].total,
            'Currently Active Routes': partyMap[key].active,
            'Completed Routes': partyMap[key].completed,
            'Total Business (Rs)': Number(partyMap[key].totalFreight.toFixed(2)),
            'Total Outstanding Due (Rs)': Number(partyMap[key].pendingRs.toFixed(2)),
            'Status': `=IF(F${rowNum}<=0,"All Clear (0 Balance)","Payment Pending")`
          };
        });
        if (csvData.length > 0) {
          csvData.push(
            buildTotalRow(
              csvData[0],
              'Client / Party Name',
              {
                'Total Trips Managed': 'B',
                'Currently Active Routes': 'C',
                'Completed Routes': 'D',
                'Total Business (Rs)': 'E',
                'Total Outstanding Due (Rs)': 'F'
              },
              csvData.length + 1
            )
          );
        }
      }

      else if (exportType === 'driver') {
        filename = `Driver_Settlement_${dateSuffix}.csv`;
        const driverMap = {};
        targetTrips.forEach(trip => {
          const dName = trip.driver_name || 'UNASSIGNED';
          if (!driverMap[dName]) driverMap[dName] = { trips: 0, totalKm: 0, totalPay: 0, pending: 0 };

          const km = parseFloat(trip.total_km) || 0;
          driverMap[dName].trips += 1;
          driverMap[dName].totalKm += km;
          driverMap[dName].totalPay += parseFloat(trip.driver_total) || (km * 4.5);
          if (!trip.driver_paid) driverMap[dName].pending += parseFloat(trip.driver_remaining) || (km * 1.0);
        });

        csvData = Object.keys(driverMap).map((key, idx) => {
          const rowNum = idx + 2;
          return {
            'Driver Name': key,
            'Total Trips': driverMap[key].trips,
            'Total KM Driven': driverMap[key].totalKm,
            'Total Pay Calculated (Rs)': Number(driverMap[key].totalPay.toFixed(2)),
            'Pending Settlement (Rs)': Number(driverMap[key].pending.toFixed(2)),
            'Status': `=IF(E${rowNum}<=0,"Settled","Unpaid Dues")`
          };
        });
        if (csvData.length > 0) {
          csvData.push(
            buildTotalRow(
              csvData[0],
              'Driver Name',
              {
                'Total Trips': 'B',
                'Total KM Driven': 'C',
                'Total Pay Calculated (Rs)': 'D',
                'Pending Settlement (Rs)': 'E'
              },
              csvData.length + 1
            )
          );
        }
      }

      if (csvData.length === 0) {
        alert("No data available for this report filter!");
        setLoading(false);
        setExportProgress(0);
        setExportStatusText('');
        return;
      }

      setExportProgress(90);
      setExportStatusText("Compiling CSV and downloading...");

      const headers = Object.keys(csvData[0]).join(',');
      const rows = csvData.map(r => Object.values(r).map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
      const blob = new Blob([`\uFEFF${headers}\n${rows}`], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      link.click();

      setExportProgress(100);
      setTimeout(() => {
        setShowExportModal(false);
        setExportProgress(0);
        setExportStatusText('');
      }, 700);

    } catch (err) {
      let errMsg = err.message;
      if (err.response?.data instanceof Blob) {
        try {
          const errText = await err.response.data.text();
          const parsedErr = JSON.parse(errText);
          if (parsedErr?.detail) errMsg = parsedErr.detail;
        } catch (parseErr) {
          console.error('Failed to parse error blob:', parseErr);
        }
      } else if (err.response?.data?.detail) {
        errMsg = err.response.data.detail;
      }
      alert("Export failed: " + errMsg);
      setExportProgress(0);
      setExportStatusText('');
    } finally {
      setLoading(false);
    }
  };

  const getPreviewData = () => {
    if (exportType === 'blue_xlsx') {
      return {
        headers: ['VEH NO', 'TAG', 'DATE', 'PARTY', 'FROM', 'TO', 'M LOCATION', 'KMS COVERED', 'KMS PENDING', 'HSD IN TANK', 'HSD', 'ROUND OFF HSD', 'ADV', 'FASTAG', 'FASTAG ROUND OFF', 'PAID HSD', 'PAID ADV', 'NILL / EXCESS / DUE', 'EWAY BILL & DATE'],
        rows: [['1438', 'A', '29/12/2026', 'GREEN SCRAPE', 'NAGPUR', 'DELHI', 'AGRA', '450', '800', '58.4', '137.05', '', '4500', '4600', '4600', '', '', '', '05/01/2027']]
      };
    }
    if (exportType === 'vehicle_xlsx') {
      const baseHeaders = ['DATE', 'FROM', 'TO', 'VEHICLE NO', 'PARTY', 'OWNER NAME', 'FREIGHT', 'UNLOADING', 'HOLDING', 'GST', 'TOTAL FREIGHT', 'ADVANCE', 'ADVANCE DATE', 'TDS', '200', 'BALANCE', 'EWAY BILL & DATE'];
      const baseRow = ['02/04/2026', 'VADODARA', 'DELHI', xlsxUseLast4 ? '1438' : 'RJ14GN1438', 'JAI LAXMI GOODS CONTAINER SERVICE VADODARA', 'JTA', '56,000', '', '', '', '56,000.00', '53,900', '03/04/2026+22/06/2026', '', '2,100', '-', '05/01/2027'];
      if (xlsxIncludeExtraCols) {
        return {
          headers: [...baseHeaders, 'POD RECEIVED DATE', 'GTA', 'L R NO.'],
          rows: [[...baseRow, '-', '-', '-']]
        };
      }
      return { headers: baseHeaders, rows: [baseRow] };
    }
    if (exportType === 'morning_sheet') {
      return {
        headers: ['V NO', 'TAG', 'LOADING DATE', 'PARTY', 'FROM', 'TO', 'M LOCATION', 'STATUS', 'YSD KMS', 'REASON'],
        rows: [['1438', 'JTA', '04-12-2026', 'TCI SUPPLY', 'BANGALORE', 'PUNE', 'CHITRADURGA', 'RUNNING', '249', '']]
      };
    }
    if (exportType === 'finance_ledger') {
      return {
        headers: ['SR', 'VEH', 'LOADING DATE', 'PARTY', 'FROM', 'TO', 'TOTAL KMS', 'M LOCATION', 'STATUS', 'YSD KMS', 'adv', 'ADV ROUND OFF', 'Adv paid', 'Adv pending', 'HSD', 'ALLOUN D HSD', 'HSD IN TANK', 'HSD Issued', 'HSD pending', 'ICICI', 'idfc', 'AXIS', 'EWAY BILL & DATE'],
        rows: [['1', 'RJ14GN5013', '2026-09-04', 'GREEN SCRAPE', 'NAGPUR', 'JAHANGIRABAD', '1250', 'Hingna, Nagpur, Maharashtra', 'RUNNING', '', '4375', '4500', '0', '4500', '227.27', '227.27', '218.87', '', '', '', '', '', '05/01/2027']]
      };
    }
    if (exportType === 'today') {
      return {
        headers: ['SR', 'VEHICLE', 'LAUNCH DATE', 'REPORTED DATE', 'UNLOAD DATE', 'DELIVERY DATE', 'FROM', 'TO', 'PARTY', 'FREIGHT', 'STATUS', 'LOCATION', 'EWAY BILL & DATE'],
        rows: [['1', 'RJ14GN5013', '04-09-2026', '-', '-', '-', 'NAGPUR', 'DELHI', 'GREEN SCRAPE', '41000', 'Ongoing', 'NAGPUR', '05/01/2027']]
      };
    }
    return {
      headers: ['DATE', 'FROM', 'TO', 'VEHICLE NO', 'PARTY', 'OWNER NAME', 'FREIGHT', 'UNLOADING', 'HOLDING', 'GST', 'TOTAL FREIGHT', 'ADVANCE', 'ADVANCE DATE', 'TDS', '200 ', 'BALANCE', 'POD RECEIVED DATE', 'GTA', 'L R NO.', 'EWAY BILL & DATE'],
      rows: [['2026-09-04', 'NAGPUR', 'JAHANGIRABAD', 'RJ14GN5013', 'GREEN SCRAPE', 'JTA', '41000', '2000', '0', '0', '43000.0', '0', '-', '0', '0', '43000.0', '-', '-', '-', '05/01/2027']]
    };
  };

  const preview = getPreviewData();

  const kpiCards = [
    { title: "Active Trucks", value: stats.activeTrucks, subtext: `${stats.availableTrucks} Available`, icon: Truck, path: "/fleet", color: "text-blue-600", bg: "bg-blue-50" },
    { title: "Active Drivers", value: stats.totalDrivers, subtext: stats.inactiveDrivers > 0 ? `${stats.inactiveDrivers} Inactive` : "Active Fleet", icon: Users, path: "/driver-history", color: "text-slate-600", bg: "bg-slate-100" },
    { title: "Active Trips", value: stats.activeTrips, subtext: "Currently En Route", icon: MapPin, path: "/trips", color: "text-emerald-600", bg: "bg-emerald-50" },
    { title: "Pending PODs", value: stats.pendingPods, subtext: "Requires Action", icon: Receipt, path: "/trips", color: "text-rose-600", bg: "bg-rose-50", alert: stats.pendingPods > 0 },
  ];

  if (loading && !showExportModal) {
    return (
      <div className="flex h-[80vh] items-center justify-center text-gray-500">
        <Loader2 className="h-8 w-8 animate-spin mr-2" /> Loading Dashboard...
      </div>
    );
  }

  return (
    <div className="space-y-8 max-w-6xl mx-auto relative p-4">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Operations Overview</h1>
          <p className="text-sm text-gray-500 mt-1">Live metrics from your logistics database</p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button onClick={() => setShowReconcileModal(true)} className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 cursor-pointer shadow-sm">
            <FileSpreadsheet className="h-4 w-4" /> Upload Statement
          </button>
          <button onClick={() => setShowTravelSheetModal(true)} className="bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 cursor-pointer shadow-sm">
            <Compass className="h-4 w-4" /> Vehicle Travel Sheet
          </button>
          <button onClick={() => setShowExportModal(true)} className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 cursor-pointer shadow-sm">
            <FileSpreadsheet className="h-4 w-4" /> Reports & Excel Export
          </button>
        </div>
      </div>

      {expiringDrivers.length > 0 && (
        <div className="bg-rose-50 border border-rose-200 p-4 rounded-xl flex items-center justify-between shadow-sm">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 bg-rose-100 text-rose-600 rounded-lg flex items-center justify-center font-bold">
              <AlertCircle className="h-5 w-5" />
            </div>
            <div>
              <h4 className="font-bold text-rose-900 text-sm">Driver License Warning</h4>
              <p className="text-xs text-rose-700">{expiringDrivers.length} active driver(s) have licenses expiring soon.</p>
            </div>
          </div>
          <button onClick={() => navigate('/driver-history', { state: { filterExpiring: true } })} className="bg-rose-600 text-white text-xs px-4 py-2 rounded-lg font-semibold hover:bg-rose-700 transition shadow-sm cursor-pointer">
            Review
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpiCards.map((kpi, idx) => (
          <div key={idx} onClick={() => navigate(kpi.path)} className="bg-white p-5 rounded-xl border border-gray-200 cursor-pointer transition hover:shadow-sm flex flex-col justify-between h-32">
            <div className="flex items-start justify-between">
              <div className="text-sm font-medium text-gray-500">{kpi.title}</div>
              <div className={`p-2 rounded-lg ${kpi.bg} ${kpi.color}`}><kpi.icon className="h-4 w-4" /></div>
            </div>
            <div>
              <div className="text-3xl font-bold text-gray-900">{kpi.value}</div>
              <div className="text-xs font-medium mt-1 text-gray-400">{kpi.subtext}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Active Trips Overview */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-sm">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between bg-gray-50/50">
          <h3 className="font-semibold text-gray-800">Recent Active Trips</h3>
          <button onClick={() => navigate('/trips')} className="text-sm text-blue-600 font-medium hover:text-blue-800 flex items-center gap-1 cursor-pointer">
            View All <ArrowRight className="h-4 w-4" />
          </button>
        </div>
        {recentTrips.length > 0 ? (
          <table className="w-full text-sm text-left">
            <thead className="bg-white text-gray-500 font-medium border-b border-gray-100">
              <tr>
                <th className="px-6 py-3">Tracking No.</th>
                <th className="px-6 py-3">Vehicle</th>
                <th className="px-6 py-3">Route</th>
                <th className="px-6 py-3">Client</th>
                <th className="px-6 py-3 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {recentTrips.map((trip) => (
                <tr key={trip.trip_id} className="hover:bg-gray-50/50 transition-colors">
                  <td className="px-6 py-4 font-medium text-blue-600">{trip.tracking_number}</td>
                  <td className="px-6 py-4 font-semibold text-gray-900">{trip.vehicle_number}</td>
                  <td className="px-6 py-4 text-gray-600">{trip.source_city} → {trip.destination_city}</td>
                  <td className="px-6 py-4 text-gray-600">{trip.party_name || '-'}</td>
                  <td className="px-6 py-4 text-right">
                    <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-amber-50 text-amber-700 border border-amber-100">
                      {trip.tracking_status || 'In-Transit'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="p-10 text-center text-gray-500">No active trips currently in the system.</div>
        )}
      </div>

      <MultiOptionReconcileModal isOpen={showReconcileModal} onClose={() => setShowReconcileModal(false)} onSyncComplete={fetchDashboardData} />
      <TravelSheetModal isOpen={showTravelSheetModal} onClose={() => setShowTravelSheetModal(false)} trips={allTripsList} assets={allAssets} />

      {/* EXPORT REPORT MODAL WITH 20-COL ORANGE AND 22-COL BLUE LAYOUTS */}
      {showExportModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white w-full max-w-5xl rounded-2xl shadow-2xl overflow-hidden flex flex-col md:flex-row h-[88vh] md:h-[620px]">
            {/* Format Selector */}
            <div className="w-full md:w-1/3 bg-gray-50 border-r border-gray-200 p-5 flex flex-col gap-2 overflow-y-auto">
              <h3 className="font-bold text-gray-900 mb-2 uppercase text-xs tracking-wider">Select Report Template</h3>
              <div 
                onClick={() => setExportType('morning_sheet')} 
                className={`p-3.5 rounded-xl border-2 cursor-pointer transition flex items-start gap-3 ${exportType === 'morning_sheet' ? 'border-rose-500 bg-rose-50/60 shadow-sm' : 'border-gray-200 hover:bg-gray-100'}`}
              >
                <MapPin className={`h-5 w-5 mt-0.5 ${exportType === 'morning_sheet' ? 'text-rose-600' : 'text-gray-400'}`}/>
                <div>
                  <div className={`font-bold text-sm ${exportType === 'morning_sheet' ? 'text-rose-900' : 'text-gray-700'}`}>Morning Location Sheet (All Fleet)</div>
                  <div className="text-[11px] text-gray-500 mt-0.5">Daily 10-column sheet for ALL vehicles (V NO, TAG, LOADING DATE, PARTY, FROM, TO, M LOCATION, STATUS, YSD KMS, REASON)</div>
                </div>
              </div>

              <div 
                onClick={() => setExportType('vehicle_xlsx')} 
                className={`p-3.5 rounded-xl border-2 cursor-pointer transition flex items-start gap-3 ${exportType === 'vehicle_xlsx' ? 'border-orange-500 bg-orange-50/60 shadow-sm' : 'border-gray-200 hover:bg-gray-100'}`}
              >
                <FileSpreadsheet className={`h-5 w-5 mt-0.5 ${exportType === 'vehicle_xlsx' ? 'text-orange-600' : 'text-gray-400'}`}/>
                <div>
                  <div className={`font-bold text-sm ${exportType === 'vehicle_xlsx' ? 'text-orange-900' : 'text-gray-700'}`}>Vehicle-Wise Freight Ledger (.xlsx)</div>
                  <div className="text-[11px] text-gray-500 mt-0.5">16-col styled Excel workbook with live formulas, SUMMARY tab &amp; per-vehicle tabs</div>
                </div>
              </div>

              <div 
                onClick={() => setExportType('detailed')} 
                className={`p-3.5 rounded-xl border-2 cursor-pointer transition flex items-start gap-3 ${exportType === 'detailed' ? 'border-amber-500 bg-amber-50/60 shadow-sm' : 'border-gray-200 hover:bg-gray-100'}`}
              >
                <Table className={`h-5 w-5 mt-0.5 ${exportType === 'detailed' ? 'text-amber-600' : 'text-gray-400'}`}/>
                <div>
                  <div className={`font-bold text-sm ${exportType === 'detailed' ? 'text-amber-900' : 'text-gray-700'}`}>Detailed Ledger (Orange Sheet)</div>
                  <div className="text-[11px] text-gray-500 mt-0.5">Exact 20-column client billing sheet (Freight, Advances, TDS, 200, POD, LR, Eway)</div>
                </div>
              </div>

              <div 
                onClick={() => setExportType('blue_xlsx')} 
                className={`p-3.5 rounded-xl border-2 cursor-pointer transition flex items-start gap-3 ${exportType === 'blue_xlsx' ? 'border-indigo-500 bg-indigo-50/60 shadow-sm' : 'border-gray-200 hover:bg-gray-100'}`}
              >
                <FileSpreadsheet className={`h-5 w-5 mt-0.5 ${exportType === 'blue_xlsx' ? 'text-indigo-600' : 'text-gray-400'}`}/>
                <div>
                  <div className={`font-bold text-sm ${exportType === 'blue_xlsx' ? 'text-indigo-900' : 'text-gray-700'}`}>Blue Finance Ledger (.xlsx — Split Running &amp; Loading)</div>
                  <div className="text-[11px] text-gray-500 mt-0.5">Two-section Excel sheet (Running/In-Transit + Loading + Summary Box + E-Way Dates)</div>
                </div>
              </div>

              <div 
                onClick={() => setExportType('finance_ledger')} 
                className={`p-3.5 rounded-xl border-2 cursor-pointer transition flex items-start gap-3 ${exportType === 'finance_ledger' ? 'border-blue-500 bg-blue-50/60 shadow-sm' : 'border-gray-200 hover:bg-gray-100'}`}
              >
                <Navigation className={`h-5 w-5 mt-0.5 ${exportType === 'finance_ledger' ? 'text-blue-600' : 'text-gray-400'}`}/>
                <div>
                  <div className={`font-bold text-sm ${exportType === 'finance_ledger' ? 'text-blue-900' : 'text-gray-700'}`}>Finance Ledger (Blue Sheet CSV)</div>
                  <div className="text-[11px] text-gray-500 mt-0.5">Split CSV fleet sheet (Running + Loading, M Location, HSD, Wage Adv, E-Way)</div>
                </div>
              </div>

              <div 
                onClick={() => setExportType('today')} 
                className={`p-3.5 rounded-xl border-2 cursor-pointer transition flex items-start gap-3 ${exportType === 'today' ? 'border-emerald-500 bg-emerald-50/60 shadow-sm' : 'border-gray-200 hover:bg-gray-100'}`}
              >
                <FileText className={`h-5 w-5 mt-0.5 ${exportType === 'today' ? 'text-emerald-600' : 'text-gray-400'}`}/>
                <div>
                  <div className={`font-bold text-sm ${exportType === 'today' ? 'text-emerald-900' : 'text-gray-700'}`}>Activity Summary</div>
                  <div className="text-[11px] text-gray-500 mt-0.5">Trips launched and completed in selected date range</div>
                </div>
              </div>

              <div 
                onClick={() => setExportType('party')} 
                className={`p-3.5 rounded-xl border-2 cursor-pointer transition flex items-start gap-3 ${exportType === 'party' ? 'border-purple-500 bg-purple-50/60 shadow-sm' : 'border-gray-200 hover:bg-gray-100'}`}
              >
                <BriefcaseBusiness className={`h-5 w-5 mt-0.5 ${exportType === 'party' ? 'text-purple-600' : 'text-gray-400'}`}/>
                <div>
                  <div className={`font-bold text-sm ${exportType === 'party' ? 'text-purple-900' : 'text-gray-700'}`}>Client Master Ledger</div>
                  <div className="text-[11px] text-gray-500 mt-0.5">Party-wise balances, total freight, and outstanding dues</div>
                </div>
              </div>
            </div>

            {/* Date Filtering & Download */}
            <div className="w-full md:w-2/3 p-6 flex flex-col justify-between bg-white overflow-y-auto">
              <div className="space-y-4">
                <div className="flex justify-between items-center border-b pb-3">
                  <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                    <FileSpreadsheet className="h-5 w-5 text-emerald-600"/> Export Configuration
                  </h2>
                  <button onClick={() => setShowExportModal(false)} className="p-1 hover:bg-gray-100 rounded text-gray-500 cursor-pointer">
                    <X className="h-5 w-5"/>
                  </button>
                </div>

                {exportType === 'morning_sheet' ? (() => {
                  const sortedModalAssets = [...allAssets].sort((a, b) => getLast4Plate(a.vehicle_number).localeCompare(getLast4Plate(b.vehicle_number)));
                  const selectedTruckSet = morningSelectedTrucks === null
                    ? new Set(sortedModalAssets.map(a => normalizeTruckPlate(a.vehicle_number)).filter(Boolean))
                    : new Set(morningSelectedTrucks.map(normalizeTruckPlate));
                  const filteredModalAssets = sortedModalAssets.filter(a => {
                    if (!morningTruckSearch.trim()) return true;
                    const q = morningTruckSearch.toLowerCase();
                    return String(a.vehicle_number || '').toLowerCase().includes(q) || String(a.driver_name || '').toLowerCase().includes(q);
                  });

                  const toggleTruck = (vn) => {
                    const norm = normalizeTruckPlate(vn);
                    const next = selectedTruckSet.has(norm)
                      ? [...selectedTruckSet].filter(x => x !== norm)
                      : [...selectedTruckSet, norm];
                    updateMorningSelectedTrucks(next);
                  };

                  const selectAllTrucks = () => {
                    updateMorningSelectedTrucks(sortedModalAssets.map(a => normalizeTruckPlate(a.vehicle_number)).filter(Boolean));
                  };

                  const clearAllTrucks = () => {
                    updateMorningSelectedTrucks([]);
                  };

                  const selectInTransitOnly = () => {
                    const inTransit = sortedModalAssets
                      .filter(a => a.current_status === 'In-Transit')
                      .map(a => normalizeTruckPlate(a.vehicle_number))
                      .filter(Boolean);
                    updateMorningSelectedTrucks(inTransit);
                  };

                  return (
                    <div className="space-y-3">
                      <div className="bg-slate-50 border border-gray-200 p-3.5 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <label className="text-xs font-bold text-slate-800 uppercase block">Report Date</label>
                          <span className="text-[11px] text-gray-500">Defaults to today&apos;s date ({formatDate(todayISO)}). Select any date to export that day&apos;s trips.</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <input
                            type="date"
                            value={morningSheetDate}
                            onChange={(e) => setMorningSheetDate(e.target.value || todayISO)}
                            className="border border-gray-300 rounded-lg px-3 py-1.5 text-xs font-bold text-slate-800 bg-white outline-none focus:ring-2 focus:ring-rose-200"
                          />
                          {morningSheetDate !== todayISO && (
                            <button
                              type="button"
                              onClick={() => setMorningSheetDate(todayISO)}
                              className="px-2.5 py-1.5 bg-slate-900 text-white text-[11px] font-bold rounded-lg cursor-pointer"
                            >
                              Today
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="bg-rose-50/50 border border-rose-200 p-4 rounded-xl space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <label className="text-xs font-bold text-rose-950 uppercase block">Truck Selection (Remembered)</label>
                            <span className="text-[11px] text-rose-700">Uncheck dummy or non-working trucks once — saved automatically for future exports.</span>
                          </div>
                        <span className="text-[11px] font-black bg-white border border-rose-200 text-rose-800 px-2.5 py-1 rounded-full whitespace-nowrap">
                          {selectedTruckSet.size} / {sortedModalAssets.length} Selected
                        </span>
                      </div>

                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setMorningTruckDropdownOpen(o => !o)}
                          className="w-full flex items-center justify-between bg-white border border-rose-300 hover:border-rose-400 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-800 shadow-sm cursor-pointer transition"
                        >
                          <span className="flex items-center gap-2 truncate">
                            <Truck className="h-4 w-4 text-rose-600 shrink-0" />
                            {selectedTruckSet.size === 0
                              ? "No trucks selected — click to choose"
                              : selectedTruckSet.size === sortedModalAssets.length
                                ? `All ${sortedModalAssets.length} Fleet Vehicles Selected`
                                : `${selectedTruckSet.size} Trucks Selected (${sortedModalAssets.filter(a => selectedTruckSet.has(normalizeTruckPlate(a.vehicle_number))).slice(0, 4).map(a => getLast4Plate(a.vehicle_number)).join(', ')}${selectedTruckSet.size > 4 ? '...' : ''})`}
                          </span>
                          <ChevronDown className={`h-4 w-4 text-gray-500 transition-transform ${morningTruckDropdownOpen ? 'rotate-180' : ''}`} />
                        </button>

                        {morningTruckDropdownOpen && (
                          <div className="mt-2 bg-white border border-gray-200 rounded-xl shadow-lg p-3 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <input
                                type="text"
                                value={morningTruckSearch}
                                onChange={(e) => setMorningTruckSearch(e.target.value)}
                                placeholder="Search truck (e.g. 1438, RJ14)..."
                                className="flex-1 min-w-[160px] border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs outline-none focus:ring-2 focus:ring-rose-200"
                              />
                              <div className="flex items-center gap-1.5 text-[11px]">
                                <button type="button" onClick={selectAllTrucks} className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-lg cursor-pointer">Select All</button>
                                <button type="button" onClick={selectInTransitOnly} className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold rounded-lg cursor-pointer">Active Only</button>
                                <button type="button" onClick={clearAllTrucks} className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold rounded-lg cursor-pointer">Clear</button>
                              </div>
                            </div>

                            <div className="max-h-48 overflow-y-auto divide-y divide-gray-100 border border-gray-100 rounded-lg">
                              {filteredModalAssets.map((asset) => {
                                const norm = normalizeTruckPlate(asset.vehicle_number);
                                const isChecked = selectedTruckSet.has(norm);
                                return (
                                  <label
                                    key={asset.vehicle_number}
                                    className={`flex items-center justify-between px-3 py-2 text-xs cursor-pointer transition ${isChecked ? 'bg-rose-50/40' : 'hover:bg-gray-50'}`}
                                  >
                                    <span className="flex items-center gap-2.5">
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={() => toggleTruck(asset.vehicle_number)}
                                        className="h-4 w-4 rounded border-gray-300 text-rose-600 cursor-pointer"
                                      />
                                      <span className="font-black text-slate-900">{getLast4Plate(asset.vehicle_number)}</span>
                                      <span className="text-gray-500 font-medium">{asset.vehicle_number}</span>
                                    </span>
                                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                      asset.current_status === 'In-Transit'
                                        ? 'bg-emerald-100 text-emerald-700'
                                        : 'bg-gray-100 text-gray-600'
                                    }`}>
                                      {asset.current_status || 'Available'}
                                    </span>
                                  </label>
                                );
                              })}
                              {filteredModalAssets.length === 0 && (
                                <div className="p-4 text-center text-xs text-gray-400">No matching vehicles found.</div>
                              )}
                            </div>

                            <div className="flex justify-end">
                              <button
                                type="button"
                                onClick={() => setMorningTruckDropdownOpen(false)}
                                className="px-3 py-1 bg-slate-900 text-white text-[11px] font-bold rounded-lg cursor-pointer"
                              >
                                Done
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                      </div>
                    </div>
                  );
                })() : exportType === 'blue_xlsx' ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-bold text-gray-700 block mb-1">Trip Status</label>
                        <select
                          value={blueXlsxStatus}
                          onChange={(e) => setBlueXlsxStatus(e.target.value)}
                          className="w-full border p-2 rounded-lg text-xs font-bold outline-none bg-white"
                        >
                          <option value="active">Active Trips</option>
                          <option value="completed">Completed Trips</option>
                          <option value="all">All Trips (Active + Completed)</option>
                        </select>
                      </div>

                      <div>
                        <label className="text-xs font-bold text-gray-700 block mb-1">HSD Rate (₹/L)</label>
                        <input
                          type="number"
                          step="0.5"
                          value={blueXlsxHsdRate}
                          onChange={(e) => setBlueXlsxHsdRate(e.target.value)}
                          className="w-full border p-2 rounded-lg text-xs font-bold outline-none bg-white"
                        />
                      </div>
                    </div>

                    <div className="bg-slate-50 border p-4 rounded-xl space-y-3">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-bold text-slate-800 uppercase block">Date Range Filter</label>
                        {(blueXlsxStartDate || blueXlsxEndDate) && (
                          <button
                            type="button"
                            onClick={() => { setBlueXlsxStartDate(''); setBlueXlsxEndDate(''); }}
                            className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <span className="text-[10px] font-bold text-gray-500 uppercase block mb-1">From Date</span>
                          <input
                            type="date"
                            value={blueXlsxStartDate}
                            onChange={(e) => setBlueXlsxStartDate(e.target.value)}
                            className="w-full border p-2 rounded-lg text-xs font-bold bg-white outline-none"
                          />
                        </div>
                        <div>
                          <span className="text-[10px] font-bold text-gray-500 uppercase block mb-1">To Date</span>
                          <input
                            type="date"
                            value={blueXlsxEndDate}
                            onChange={(e) => setBlueXlsxEndDate(e.target.value)}
                            className="w-full border p-2 rounded-lg text-xs font-bold bg-white outline-none"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                ) : exportType === 'vehicle_xlsx' ? (() => {
                  const vehicleMap = {};
                  [...allAssets, ...allTripsList].forEach((item) => {
                    const raw = String(item?.vehicle_number || '').trim().toUpperCase();
                    const norm = normalizeTruckPlate(raw);
                    if (norm && (!vehicleMap[norm] || raw.length > vehicleMap[norm].length)) {
                      vehicleMap[norm] = raw;
                    }
                  });
                  const sortedVehicles = Object.values(vehicleMap).sort((a, b) =>
                    getLast4Plate(a).localeCompare(getLast4Plate(b))
                  );

                  return (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="text-xs font-bold text-gray-700 block mb-1">Vehicle Selection</label>
                          <select
                            value={xlsxVehicleNo}
                            onChange={(e) => setXlsxVehicleNo(e.target.value)}
                            className="w-full border p-2 rounded-lg text-xs font-bold outline-none bg-white"
                          >
                            <option value="ALL">All Vehicles (Multi-Tab Excel)</option>
                            {sortedVehicles.map((vn) => (
                              <option key={vn} value={vn}>
                                {getLast4Plate(vn)} — {vn}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-xs font-bold text-gray-700 block mb-1">Status Filter</label>
                          <select
                            value={customStatus}
                            onChange={(e) => setCustomStatus(e.target.value)}
                            className="w-full border p-2 rounded-lg text-xs font-bold outline-none bg-white"
                          >
                            <option value="All">All Historical Trips</option>
                            <option value="Active">Only Active / In-Transit Trips</option>
                            <option value="Completed">Only Completed / Delivered Trips</option>
                          </select>
                        </div>
                      </div>

                      <div className="bg-orange-50/50 border border-orange-200 p-3.5 rounded-xl space-y-2">
                        <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={xlsxUseLast4}
                            onChange={(e) => setXlsxUseLast4(e.target.checked)}
                            className="h-4 w-4 rounded border-gray-300 text-orange-600 cursor-pointer"
                          />
                          Show Last 4 Digits of Vehicle No (e.g., 1438)
                        </label>
                        <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={xlsxIncludeExtraCols}
                            onChange={(e) => setXlsxIncludeExtraCols(e.target.checked)}
                            className="h-4 w-4 rounded border-gray-300 text-orange-600 cursor-pointer"
                          />
                          Include Extra Columns (POD, GTA, LR)
                        </label>
                      </div>

                      <div className="bg-slate-50 border p-4 rounded-xl space-y-3">
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-bold text-slate-800 uppercase block">Date Scope</label>
                          <label className="flex items-center gap-2 text-xs font-bold text-emerald-700 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={xlsxAllDates}
                              onChange={(e) => setXlsxAllDates(e.target.checked)}
                              className="h-4 w-4 rounded border-gray-300 text-emerald-600 cursor-pointer"
                            />
                            All Dates (Full History)
                          </label>
                        </div>
                        {!xlsxAllDates && (
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <span className="text-[10px] font-bold text-gray-500 uppercase block mb-1">From Date</span>
                              <input type="date" value={filterStartDate} onChange={e => setFilterStartDate(e.target.value)} className="w-full border p-2 rounded-lg text-xs font-bold bg-white outline-none" />
                            </div>
                            <div>
                              <span className="text-[10px] font-bold text-gray-500 uppercase block mb-1">To Date</span>
                              <input type="date" value={filterEndDate} onChange={e => setFilterEndDate(e.target.value)} className="w-full border p-2 rounded-lg text-xs font-bold bg-white outline-none" />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })() : (
                  <>
                    <div>
                      <label className="text-xs font-bold text-gray-700 block mb-1">Status Filter</label>
                      <select value={customStatus} onChange={e => setCustomStatus(e.target.value)} className="w-full border p-2 rounded-lg text-xs font-bold outline-none bg-white">
                        <option value="All">All Historical Trips</option>
                        <option value="Active">Only Active / In-Transit Trips</option>
                        <option value="Completed">Only Completed / Delivered Trips</option>
                      </select>
                    </div>

                    <div className="bg-slate-50 border p-4 rounded-xl space-y-3">
                      <label className="text-xs font-bold text-slate-800 uppercase block">Date Range Filter</label>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <span className="text-[10px] font-bold text-gray-500 uppercase block mb-1">From Date</span>
                          <input type="date" value={filterStartDate} onChange={e => setFilterStartDate(e.target.value)} className="w-full border p-2 rounded-lg text-xs font-bold bg-white outline-none" />
                        </div>
                        <div>
                          <span className="text-[10px] font-bold text-gray-500 uppercase block mb-1">To Date</span>
                          <input type="date" value={filterEndDate} onChange={e => setFilterEndDate(e.target.value)} className="w-full border p-2 rounded-lg text-xs font-bold bg-white outline-none" />
                        </div>
                      </div>
                    </div>
                  </>
                )}

                <div className="border border-gray-200 rounded-lg p-2.5 bg-gray-50 text-[10px] font-mono overflow-x-auto">
                  <span className="font-bold text-gray-600 block mb-1">Export Columns ({preview.headers.length} Columns):</span>
                  <div className="text-gray-500 whitespace-nowrap">{preview.headers.join(' | ')}</div>
                </div>
              </div>

              {exportProgress > 0 && (
                <div className="pt-3 pb-1 border-t mt-4">
                  <div className="flex justify-between items-center mb-1 text-xs">
                    <span className="font-bold text-slate-700 flex items-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                      {exportStatusText}
                    </span>
                    <span className="font-mono font-bold text-emerald-600">{exportProgress}%</span>
                  </div>
                  <div className="w-full bg-gray-200 h-2 rounded-full overflow-hidden">
                    <div 
                      className="bg-emerald-600 h-2 transition-all duration-300 rounded-full" 
                      style={{ width: `${exportProgress}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t mt-2">
                <button 
                  onClick={() => setShowExportModal(false)} 
                  disabled={exportProgress > 0} 
                  className="px-4 py-2 text-xs font-bold text-gray-600 hover:bg-gray-100 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button 
                  onClick={generateReport} 
                  disabled={exportProgress > 0} 
                  className="px-6 py-2.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-sm transition flex items-center gap-2 cursor-pointer disabled:bg-emerald-400"
                >
                  {exportProgress > 0 ? <Loader2 className="h-4 w-4 animate-spin"/> : <Download className="h-4 w-4"/>} 
                  {exportProgress > 0
                    ? "Exporting..."
                    : exportType === 'blue_xlsx'
                      ? "Download Blue Finance (.xlsx)"
                      : exportType === 'vehicle_xlsx'
                        ? "Download Vehicle Ledger (.xlsx)"
                        : `Download ${exportType === 'morning_sheet' ? 'Morning Location Sheet' : exportType === 'detailed' ? 'Orange Sheet' : exportType === 'finance_ledger' ? 'Blue Sheet' : 'Report'} CSV`}
                </button>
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

export default Dashboard; 