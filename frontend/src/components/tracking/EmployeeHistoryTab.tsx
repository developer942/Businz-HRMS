import React, { useState, useMemo } from 'react';
import { MapPin, Eye, Calendar, Clock, CheckCircle2 } from 'lucide-react';
import { useHRMS } from '../../context/HRMSContext';
import { FieldAssignment, FieldTripSession } from '../../types/tracking';
import { StandardTablePagination } from '../common/StandardTablePagination';
import { EmployeeFieldActivityModal } from './EmployeeFieldActivityModal';
import { formatKm, formatTimeAmPm, calculateSequentialRouteMetrics } from '../../services/trackingEngine';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { formatCompactAddress, getBestKnownAddress } from '../../services/trackingGeocodeService';

export const EmployeeHistoryTab: React.FC = () => {
  const { currentUser, fieldAssignments, tripSessions } = useHRMS();

  const [inspectingItem, setInspectingItem] = useState<{ assignment: FieldAssignment; trip?: FieldTripSession } | null>(null);
  const [pageSize, setPageSize] = useState<number>(10);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // STRICTLY SCOPED to logged in employee only (includes both assigned field visits AND Tracking Field duty sessions)!
  const myRecords = useMemo(() => {
    const matchesCurrentUser = (empId?: string, empName?: string) => {
      const idLow = String(empId || '').trim().toLowerCase();
      const nameLow = String(empName || '').trim().toLowerCase();
      const curEmpLow = String(currentUser.employeeId || '').trim().toLowerCase();
      const curIdLow = String(currentUser.id || '').trim().toLowerCase();
      const curNameLow = String(currentUser.name || '').trim().toLowerCase();
      return (
        (curEmpLow !== '' && idLow === curEmpLow) ||
        (curIdLow !== '' && idLow === curIdLow) ||
        (curNameLow !== '' && nameLow !== '' && nameLow.includes(curNameLow))
      );
    };

    const usedTripIds = new Set<string>();
    const assignmentRows = fieldAssignments
      .filter((a) => matchesCurrentUser(a.employeeId, a.employeeName))
      .map((assignment) => {
        const trip = tripSessions.find((t) => t.assignmentId === assignment.id) ||
                     tripSessions.find((t) => t.employeeId === assignment.employeeId && t.tripStartTime?.startsWith(assignment.startDate));
        if (trip?.id) usedTripIds.add(trip.id);

        const startTime = trip?.tripStartTime
          ? new Date(trip.tripStartTime).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
          : formatTimeAmPm(assignment.startTime);

        const endTime = trip?.tripEndTime
          ? new Date(trip.tripEndTime).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
          : (assignment.status === 'Completed' ? formatTimeAmPm(assignment.endTime) : '—');

        const metrics = trip
          ? calculateSequentialRouteMetrics(
              trip.locationPoints || [],
              trip.segments,
              trip.tripEndTime || trip.checkOutTime
            )
          : null;

        return {
          id: assignment.id,
          assignment,
          trip,
          date: assignment.startDate,
          dutyType: assignment.dutyType,
          customerSiteName: assignment.customerSiteName,
          siteAddress: getBestKnownAddress(trip?.startAddress, assignment.siteAddress) || assignment.siteAddress,
          punchInAddress: getBestKnownAddress(trip?.startAddress, assignment.siteAddress) || undefined,
          punchOutAddress: getBestKnownAddress(trip?.endAddress) || undefined,
          startTime,
          endTime,
          kmTravelled: metrics ? metrics.verifiedKm : trip?.totalKm || 0,
          unverifiedGapKm: metrics ? metrics.unverifiedGapKm : 0,
          status: trip?.status || assignment.status
        };
      });

    const standaloneTrips = tripSessions
      .filter((t) => !usedTripIds.has(t.id) && matchesCurrentUser(t.employeeId, t.employeeName))
      .map((trip) => {
        const tripDate = (trip.tripStartTime || trip.createdAt || new Date().toISOString()).slice(0, 10);
        const startTime = trip.tripStartTime
          ? new Date(trip.tripStartTime).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
          : '—';
        const endTime = trip.checkOutTime || trip.tripEndTime
          ? new Date(trip.checkOutTime || trip.tripEndTime || '').toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
          : '—';
        const metrics = calculateSequentialRouteMetrics(
          trip.locationPoints || [],
          trip.segments,
          trip.tripEndTime || trip.checkOutTime
        );
        const punchInAddress = getBestKnownAddress(trip.startAddress) || undefined;
        const punchOutAddress = getBestKnownAddress(trip.endAddress) || undefined;
        const syntheticAssignment: FieldAssignment = {
          id: trip.id,
          employeeId: trip.employeeId,
          employeeName: trip.employeeName || currentUser.name || 'Employee',
          department: trip.department || currentUser.department || 'Operations',
          dutyType: 'Permanent Field',
          scheduleType: 'One Day',
          startDate: tripDate,
          endDate: tripDate,
          startTime: '09:00',
          endTime: '18:00',
          customerSiteName: trip.customerSiteName || 'Tracking Field Duty',
          siteAddress: punchInAddress || 'Punch In Location',
          purpose: 'Tracking Field Attendance Session',
          trackingRequired: true,
          travelKmRequired: true,
          attendanceType: 'Flexible Field Check-in',
          allowedRadiusMeters: 200,
          isPermanentField: true,
          status: trip.status === 'Completed' ? 'Completed' : 'Active',
          createdAt: trip.createdAt || trip.tripStartTime,
          updatedAt: trip.updatedAt || trip.tripStartTime,
        };
        return {
          id: trip.id,
          assignment: syntheticAssignment,
          trip,
          date: tripDate,
          dutyType: trip.dutyType || 'Permanent Field',
          customerSiteName: trip.customerSiteName || 'Tracking Field Duty',
          siteAddress: punchInAddress || 'Field Route',
          punchInAddress,
          punchOutAddress,
          startTime,
          endTime,
          kmTravelled: metrics.verifiedKm || trip.totalKm || 0,
          unverifiedGapKm: metrics.unverifiedGapKm || 0,
          status: trip.status || 'Active'
        };
      });

    return [...assignmentRows, ...standaloneTrips].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }, [fieldAssignments, tripSessions, currentUser]);

  const paginatedData = useMemo(() => {
    if (typeof window !== 'undefined' && window.innerWidth <= 1024) {
      return myRecords;
    }
    const start = (currentPage - 1) * pageSize;
    return myRecords.slice(start, start + pageSize);
  }, [myRecords, currentPage, pageSize]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div>
        <h2 style={{ fontSize: '1.4rem', fontWeight: 800, color: '#0B1A2D', margin: 0 }}>
          My Travel & Field History
        </h2>
        <p style={{ fontSize: '0.84rem', color: '#64748B', marginTop: '3px' }}>
          Your personal duty assignments, logged travel distances, and verified field attendance history.
        </p>
      </div>

      <div
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '16px',
          border: '1px solid #E7ECF3',
          boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          overflow: 'hidden'
        }}
      >
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
            <thead>
              <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', color: '#475569', fontSize: '0.78rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                <th style={{ padding: '12px 20px', fontWeight: 700 }}>Date</th>
                <th style={{ padding: '12px 16px', fontWeight: 700 }}>Duty Type</th>
                <th style={{ padding: '12px 16px', fontWeight: 700 }}>Customer / Site</th>
                <th style={{ padding: '12px 16px', fontWeight: 700 }}>Start Time</th>
                <th style={{ padding: '12px 16px', fontWeight: 700 }}>End Time</th>
                <th style={{ padding: '12px 16px', fontWeight: 700 }}>KM Travelled</th>
                <th style={{ padding: '12px 16px', fontWeight: 700 }}>Status</th>
                <th style={{ padding: '12px 20px', fontWeight: 700, textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {paginatedData.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: '40px 20px', textAlign: 'center', color: '#94A3B8' }}>
                    No field duty history records found.
                  </td>
                </tr>
              ) : (
                paginatedData.map((rec) => (
                  <tr
                    key={rec.id}
                    style={{
                      borderBottom: '1px solid #F1F5F9',
                      transition: 'background-color 0.15s'
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#F8FAFC')}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >
                    <td style={{ padding: '14px 20px', color: '#0B1A2D', fontWeight: 600 }}>
                      {formatDateDDMMYYYY(rec.date)}
                    </td>

                    <td style={{ padding: '14px 16px', whiteSpace: 'nowrap' }}>
                      <span
                        style={{
                          padding: '3px 10px',
                          borderRadius: '9999px',
                          fontSize: '0.74rem',
                          fontWeight: 700,
                          backgroundColor: rec.dutyType === 'Site Visit' ? '#FEF3C7' : '#F1F5F9',
                          color: rec.dutyType === 'Site Visit' ? '#B45309' : '#334155',
                          whiteSpace: 'nowrap',
                          display: 'inline-block'
                        }}
                      >
                        {rec.dutyType}
                      </span>
                    </td>

                    <td style={{ padding: '14px 16px', maxWidth: '240px' }}>
                      <div style={{ fontWeight: 700, color: '#0B1A2D', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {rec.customerSiteName}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#64748B', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {rec.siteAddress}
                      </div>
                    </td>

                    <td style={{ padding: '14px 16px', color: '#475569', maxWidth: '190px', verticalAlign: 'top' }}>
                      <div style={{ fontWeight: 700, color: '#0F172A' }}>{rec.startTime}</div>
                      {rec.punchInAddress && (
                        <div title={rec.punchInAddress} style={{ fontSize: '0.71rem', color: '#64748B', marginTop: '2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          ● {formatCompactAddress(rec.punchInAddress, 2) || rec.punchInAddress}
                        </div>
                      )}
                    </td>

                    <td style={{ padding: '14px 16px', color: '#475569', maxWidth: '190px', verticalAlign: 'top' }}>
                      <div style={{ fontWeight: 700, color: '#0F172A' }}>{rec.endTime}</div>
                      {rec.punchOutAddress && (
                        <div title={rec.punchOutAddress} style={{ fontSize: '0.71rem', color: '#64748B', marginTop: '2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          ● {formatCompactAddress(rec.punchOutAddress, 2) || rec.punchOutAddress}
                        </div>
                      )}
                    </td>

                    <td style={{ padding: '14px 16px', fontWeight: 800, color: '#0E7490' }}>
                      {formatKm(rec.kmTravelled)}
                    </td>

                    <td style={{ padding: '14px 16px' }}>
                      <span
                        style={{
                          padding: '3px 9px',
                          borderRadius: '9999px',
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          backgroundColor: rec.status === 'Completed' ? '#DCFCE7' : '#ECFEFF',
                          color: rec.status === 'Completed' ? '#16A34A' : '#0E7490'
                        }}
                      >
                        {rec.status}
                      </span>
                    </td>

                    <td style={{ padding: '14px 20px', textAlign: 'right' }}>
                      <button
                        type="button"
                        onClick={() => setInspectingItem({ assignment: rec.assignment, trip: rec.trip })}
                        title="View Route"
                        aria-label="View Route"
                        style={{
                          backgroundColor: '#FFFFFF',
                          color: '#0E7490',
                          border: '1px solid #A5F3FC',
                          borderRadius: '8px',
                          padding: '6px 10px',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center'
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#ECFEFF')}
                        onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = '#FFFFFF')}
                      >
                        <MapPin size={15} />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <StandardTablePagination
          currentPage={currentPage}
          totalEntries={myRecords.length}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
          onPageSizeChange={setPageSize}
          pageSizeOptions={[5, 10]}
        />
      </div>

      {inspectingItem && (
        <EmployeeFieldActivityModal
          assignment={inspectingItem.assignment}
          trip={inspectingItem.trip || tripSessions.find((t) => t.assignmentId === inspectingItem.assignment.id || t.id === inspectingItem.assignment.id)}
          onClose={() => setInspectingItem(null)}
        />
      )}
    </div>
  );
};
