import axios from 'axios';

/**
 * Checks with the backend whether a bill number is already assigned to another trip.
 * Blank bill numbers are allowed and never flagged as duplicates.
 */
export async function checkBillNoDuplicate(apiBase, billNo, tripId) {
  const clean = String(billNo || '').trim();
  if (!clean) return { exists: false, message: '' };
  try {
    const res = await axios.get(`${apiBase}/finances/check-bill-no`, {
      params: { bill_no: clean, trip_id: tripId || undefined }
    });
    if (res.data?.exists) {
      return {
        exists: true,
        message: res.data.message || `Bill number '${clean}' already exists!`
      };
    }
    return { exists: false, message: '' };
  } catch {
    return { exists: false, message: '' };
  }
}
