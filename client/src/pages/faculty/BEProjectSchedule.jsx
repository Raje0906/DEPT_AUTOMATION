import React, { useState, useEffect, useCallback, useMemo, memo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import api from '../../api/axios';
import { useAuth } from '../../contexts/AuthContext';
import toast from 'react-hot-toast';
import Button from '../../components/common/Button';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function formatWeekdayDate(dateStr) {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length !== 3) return dateStr;
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const d = parseInt(parts[2], 10);
  if (isNaN(y) || isNaN(m) || isNaN(d)) return dateStr;
  const dateObj = new Date(y, m - 1, d);
  const dayName = WEEKDAYS[dateObj.getDay()];
  const dd = String(d).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  return `${dayName}, ${dd}/${mm}/${y}`;
}

const ScheduleRow = memo(function ScheduleRow({
  index,
  guide,
  row,
  hasConflict,
  isFromPanelMatrix,
  onRowChange,
  onExaminerChange,
}) {
  const weekdayFormatted = formatWeekdayDate(row.date);
  const currentExaminer = row.examiner_name || '';

  return (
    <tr
      className={`border-b border-[#D4D0C8] last:border-b-0 transition-colors ${
        hasConflict ? 'bg-amber-50/45 hover:bg-amber-50/70' : 'hover:bg-slate-50/50'
      }`}
    >
      {/* Sr. No. */}
      <td className="p-3 text-center font-mono text-slate-600 border-r border-[#D4D0C8]">
        {index + 1}
      </td>

      {/* Guide Name */}
      <td className="p-3 border-r border-[#D4D0C8]">
        <div className="font-medium text-slate-900">{guide.guide_name}</div>
        {guide.guide_designation && (
          <div className="text-[10px] text-slate-500 mt-0.5">{guide.guide_designation}</div>
        )}
      </td>

      {/* Assign Examiner */}
      <td className="p-3 border-r border-[#D4D0C8]">
        <div className="space-y-1">
          <input
            id={`be-examiner-input-${guide.guide_id}`}
            list="be-examiners-list"
            type="text"
            placeholder="Select or type examiner"
            value={currentExaminer}
            onChange={(e) => onExaminerChange(guide.guide_id, e.target.value)}
            className="w-full p-1.5 border border-[#D4D0C8] hover:border-[#1E2D5A] focus:border-[#1E2D5A] rounded text-xs bg-white focus:outline-none transition-colors"
          />
          <div className="flex items-center justify-between text-[10px] text-slate-500">
            <span>All groups under {guide.guide_name.split(' ')[0]}</span>
            {currentExaminer && (
              <span className={isFromPanelMatrix ? 'text-indigo-700 font-semibold' : 'text-emerald-700 font-semibold'}>
                {isFromPanelMatrix ? 'Panel Matrix' : 'Assigned'}
              </span>
            )}
          </div>
        </div>
      </td>

      {/* Group Nos. */}
      <td
        className="p-3 font-mono text-slate-800 border-r border-[#D4D0C8]"
        title={guide.group_codes.join(', ')}
      >
        {guide.group_nos.join(', ')}
      </td>

      {/* Room No. */}
      <td className="p-3 border-r border-[#D4D0C8]">
        <input
          id={`be-room-input-${guide.guide_id}`}
          type="text"
          placeholder="Room no."
          value={row.room_no}
          onChange={(e) => onRowChange(guide.guide_id, 'room_no', e.target.value)}
          className="w-full p-1.5 border border-transparent hover:border-[#D4D0C8] focus:border-[#1E2D5A] rounded text-xs bg-transparent focus:bg-white focus:outline-none transition-colors"
        />
      </td>

      {/* Date and time */}
      <td className="p-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="flex items-center gap-1.5">
            <input
              id={`be-date-input-${guide.guide_id}`}
              type="date"
              value={row.date}
              onChange={(e) => onRowChange(guide.guide_id, 'date', e.target.value)}
              className="p-1.5 border border-[#D4D0C8] rounded text-xs bg-white focus:border-[#1E2D5A] focus:outline-none"
            />
            {weekdayFormatted && (
              <span className="text-[11px] text-[#1E2D5A] font-medium whitespace-nowrap">
                {weekdayFormatted}
              </span>
            )}
          </div>
          <input
            id={`be-time-input-${guide.guide_id}`}
            type="text"
            placeholder="e.g. 9:00 AM onwards"
            value={row.time_text}
            onChange={(e) => onRowChange(guide.guide_id, 'time_text', e.target.value)}
            className="flex-1 p-1.5 border border-transparent hover:border-[#D4D0C8] focus:border-[#1E2D5A] rounded text-xs bg-transparent focus:bg-white focus:outline-none transition-colors"
          />
        </div>
      </td>
    </tr>
  );
});

export default function BEProjectSchedule({ embedded = false, academicYearProp = null }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const isHOD = user?.role === 'hod';
  const isCoordinator = user?.role === 'faculty' && user?.is_project_coordinator;
  const backPath = isHOD ? '/hod/projects' : '/faculty/project-coordination';

  const [localAcademicYear, setLocalAcademicYear] = useState(location.state?.academicYear || '2026-27');
  const academicYear = embedded && academicYearProp ? academicYearProp : localAcademicYear;
  const [loading, setLoading] = useState(true);
  const [tabs, setTabs] = useState([]);
  const [activeTabKey, setActiveTabKey] = useState('');
  const [guides, setGuides] = useState([]);
  const [facultyList, setFacultyList] = useState([]);
  const [unassignedGroups, setUnassignedGroups] = useState([]);
  const [stageMentorsByGuide, setStageMentorsByGuide] = useState({});
  const [scheduleData, setScheduleData] = useState({});
  const [dirtyTabs, setDirtyTabs] = useState({});
  const [saving, setSaving] = useState(false);

  // Filters & bulk tools
  const [searchQuery, setSearchQuery] = useState('');
  const [bulkDate, setBulkDate] = useState('');
  const [bulkTime, setBulkTime] = useState('');

  // Guard unauthorized direct navigation
  useEffect(() => {
    if (!embedded && user && !isHOD && !isCoordinator) {
      toast.error('Access restricted to BE Project Coordinator or HOD');
      navigate('/faculty', { replace: true });
    }
  }, [embedded, user, isHOD, isCoordinator, navigate]);

  // O(1) faculty lookup by lowercase name
  const facultyByNameMap = useMemo(() => {
    const map = new Map();
    for (const f of facultyList) {
      if (f.name) map.set(f.name.trim().toLowerCase(), f);
    }
    return map;
  }, [facultyList]);

  const loadSchedules = useCallback(async (ay) => {
    setLoading(true);
    try {
      const { data } = await api.get(`/projects/presentation-schedules?academic_year=${encodeURIComponent(ay)}`);
      const loadedTabs = data.tabs || [];
      const loadedGuides = data.guides || [];
      const loadedMentors = data.stage_mentors_by_guide || {};
      const savedSchedules = data.schedules || {};

      setTabs(loadedTabs);
      setGuides(loadedGuides);
      setFacultyList(data.faculty_list || []);
      setUnassignedGroups(data.unassigned_groups || []);
      setStageMentorsByGuide(loadedMentors);

      const initialSchedules = {};
      for (const tab of loadedTabs) {
        const saved = savedSchedules[tab.key] || {};
        const stageMentors = tab.stage_id ? (loadedMentors[tab.stage_id] || {}) : {};
        const rowsObj = {};

        for (const g of loadedGuides) {
          const savedRow = saved.rows?.[g.guide_id] || {};
          const panelFallback = stageMentors[g.guide_id] || null;
          rowsObj[g.guide_id] = {
            guide_id: g.guide_id,
            room_no: savedRow.room_no || '',
            date: savedRow.date || '',
            time_text: savedRow.time_text || '',
            examiner_name: savedRow.examiner_name || panelFallback?.examiner_name || '',
            examiner_faculty_id: savedRow.examiner_faculty_id || panelFallback?.examiner_faculty_id || null,
            _fromPanelMatrix: !savedRow.examiner_name && Boolean(panelFallback?.examiner_name),
          };
        }

        initialSchedules[tab.key] = {
          stage_id: tab.stage_id,
          title: saved.title || tab.defaultTitle,
          updated_at: saved.updated_at || null,
          updated_by_name: saved.updated_by_name || null,
          rows: rowsObj,
        };
      }

      setScheduleData(initialSchedules);
      setDirtyTabs({});

      // Determine active tab (preserve route state stageId if passed)
      const requestedStageKey = location.state?.stageId ? `stage_${location.state.stageId}` : null;
      const defaultTab = (requestedStageKey && loadedTabs.find(t => t.key === requestedStageKey))
        || loadedTabs[0];
      setActiveTabKey(defaultTab ? defaultTab.key : '');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load BE project presentation schedules');
    } finally {
      setLoading(false);
    }
  }, [location.state]);

  useEffect(() => {
    if (isHOD || isCoordinator) {
      loadSchedules(academicYear);
    }
  }, [academicYear, isHOD, isCoordinator, loadSchedules]);

  const isCurrentDirty = Boolean(dirtyTabs[activeTabKey]);
  const hasAnyDirty = useMemo(() => Object.values(dirtyTabs).some(Boolean), [dirtyTabs]);

  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (hasAnyDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasAnyDirty]);

  const activeTabObj = useMemo(
    () => tabs.find((t) => t.key === activeTabKey) || tabs[0] || null,
    [tabs, activeTabKey]
  );

  // Pick the default source tab (previous stage if available, otherwise the first other stage)
  const copySourceTab = useMemo(() => {
    if (tabs.length < 2) return null;
    const activeIdx = tabs.findIndex((t) => t.key === activeTabKey);
    if (activeIdx > 0) return tabs[activeIdx - 1];
    return tabs.find((t) => t.key !== activeTabKey) || null;
  }, [tabs, activeTabKey]);

  const currentSchedule = useMemo(() => {
    return scheduleData[activeTabKey] || {
      stage_id: activeTabObj?.stage_id || null,
      title: activeTabObj?.defaultTitle || 'BE Project Presentation Schedule',
      rows: {},
      updated_at: null,
      updated_by_name: null,
    };
  }, [scheduleData, activeTabKey, activeTabObj]);

  const markDirty = useCallback((key) => {
    setDirtyTabs((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }, []);

  const handleRowChange = useCallback((guideId, field, value) => {
    setScheduleData((prev) => {
      const pres = prev[activeTabKey] || { title: '', rows: {} };
      const existing = pres.rows[guideId] || {
        guide_id: guideId,
        room_no: '',
        date: '',
        time_text: '',
        examiner_name: '',
        examiner_faculty_id: null,
      };
      return {
        ...prev,
        [activeTabKey]: {
          ...pres,
          rows: {
            ...pres.rows,
            [guideId]: {
              ...existing,
              [field]: value,
            },
          },
        },
      };
    });
    markDirty(activeTabKey);
  }, [activeTabKey, markDirty]);

  const handleExaminerChange = useCallback((guideId, newExaminerName) => {
    const matched = facultyByNameMap.get((newExaminerName || '').trim().toLowerCase());
    const examinerFacultyId = matched ? matched.id : null;

    setScheduleData((prev) => {
      const pres = prev[activeTabKey] || { title: '', rows: {} };
      const existing = pres.rows[guideId] || {
        guide_id: guideId,
        room_no: '',
        date: '',
        time_text: '',
        examiner_name: '',
        examiner_faculty_id: null,
      };
      return {
        ...prev,
        [activeTabKey]: {
          ...pres,
          rows: {
            ...pres.rows,
            [guideId]: {
              ...existing,
              examiner_name: newExaminerName,
              examiner_faculty_id: examinerFacultyId,
              _fromPanelMatrix: false,
            },
          },
        },
      };
    });
    markDirty(activeTabKey);
  }, [activeTabKey, facultyByNameMap, markDirty]);

  const handleTitleChange = (newTitle) => {
    setScheduleData((prev) => ({
      ...prev,
      [activeTabKey]: {
        ...(prev[activeTabKey] || {}),
        title: newTitle,
      },
    }));
    markDirty(activeTabKey);
  };

  const handleApplyToAllRows = () => {
    if (!bulkDate && !bulkTime) {
      toast.error('Enter a date or time to apply to all rows');
      return;
    }
    setScheduleData((prev) => {
      const pres = prev[activeTabKey] || { title: '', rows: {} };
      const updatedRows = { ...pres.rows };
      for (const g of guides) {
        const existing = updatedRows[g.guide_id] || {
          guide_id: g.guide_id,
          room_no: '',
          date: '',
          time_text: '',
          examiner_name: '',
          examiner_faculty_id: null,
        };
        updatedRows[g.guide_id] = {
          ...existing,
          date: bulkDate !== '' ? bulkDate : existing.date,
          time_text: bulkTime !== '' ? bulkTime : existing.time_text,
        };
      }
      return {
        ...prev,
        [activeTabKey]: {
          ...pres,
          rows: updatedRows,
        },
      };
    });
    markDirty(activeTabKey);
    toast.success('Applied date and time to all rows');
  };

  const handleCopyFromTab = () => {
    if (!copySourceTab || copySourceTab.key === activeTabKey) return;
    const sourceSchedule = scheduleData[copySourceTab.key];
    if (!sourceSchedule || !sourceSchedule.rows) {
      toast.error(`${copySourceTab.label} has no rows to copy`);
      return;
    }
    const confirmed = window.confirm(
      `Copy schedule rows from "${copySourceTab.label}"? This will overwrite room, examiner and date/time values for matching guides in "${activeTabObj?.label || activeTabKey}".`
    );
    if (!confirmed) return;

    setScheduleData((prev) => {
      const currentPres = prev[activeTabKey] || { title: '', rows: {} };
      const newRows = { ...currentPres.rows };
      for (const g of guides) {
        const sourceRow = sourceSchedule.rows[g.guide_id];
        if (sourceRow) {
          newRows[g.guide_id] = {
            guide_id: g.guide_id,
            room_no: sourceRow.room_no || '',
            date: sourceRow.date || '',
            time_text: sourceRow.time_text || '',
            examiner_name: sourceRow.examiner_name || '',
            examiner_faculty_id: sourceRow.examiner_faculty_id || null,
            _fromPanelMatrix: Boolean(sourceRow._fromPanelMatrix),
          };
        }
      }
      return {
        ...prev,
        [activeTabKey]: {
          ...currentPres,
          rows: newRows,
        },
      };
    });
    markDirty(activeTabKey);
    toast.success(`Copied schedule values from ${copySourceTab.label}`);
  };

  const hasStagePanelMentors = useMemo(() => {
    if (!activeTabObj?.stage_id) return false;
    const byGuide = stageMentorsByGuide[activeTabObj.stage_id];
    return Boolean(byGuide && Object.keys(byGuide).length > 0);
  }, [activeTabObj, stageMentorsByGuide]);

  const handleSyncPanelMentors = () => {
    if (!activeTabObj?.stage_id) return;
    const byGuide = stageMentorsByGuide[activeTabObj.stage_id] || {};
    let updatedCount = 0;

    setScheduleData((prev) => {
      const pres = prev[activeTabKey] || { title: '', rows: {} };
      const nextRows = { ...pres.rows };
      for (const g of guides) {
        const mentorInfo = byGuide[g.guide_id];
        if (mentorInfo?.examiner_name) {
          const existing = nextRows[g.guide_id] || { guide_id: g.guide_id, room_no: '', date: '', time_text: '' };
          nextRows[g.guide_id] = {
            ...existing,
            examiner_name: mentorInfo.examiner_name,
            examiner_faculty_id: mentorInfo.examiner_faculty_id,
            _fromPanelMatrix: true,
          };
          updatedCount++;
        }
      }
      return {
        ...prev,
        [activeTabKey]: {
          ...pres,
          rows: nextRows,
        },
      };
    });

    if (updatedCount > 0) {
      markDirty(activeTabKey);
      toast.success(`Synced panel mentors for ${updatedCount} guide(s) from Panel Matrix`);
    } else {
      toast('No panel mentors found in Panel Matrix for this stage');
    }
  };

  const handleSave = async () => {
    if (!activeTabKey) return;
    setSaving(true);
    try {
      const payloadRows = guides.map((g) => {
        const row = currentSchedule.rows[g.guide_id] || {};
        return {
          guide_id: g.guide_id,
          room_no: row.room_no || '',
          date: row.date || null,
          time_text: row.time_text || '',
          examiner_name: row.examiner_name || '',
          examiner_faculty_id: row.examiner_faculty_id || null,
        };
      });

      const { data } = await api.put(
        `/projects/presentation-schedules/${encodeURIComponent(activeTabKey)}`,
        {
          academic_year: academicYear,
          stage_id: activeTabObj?.stage_id || null,
          title: currentSchedule.title,
          rows: payloadRows,
        }
      );

      setScheduleData((prev) => ({
        ...prev,
        [activeTabKey]: {
          ...prev[activeTabKey],
          updated_at: data.updated_at,
          updated_by_name: data.updated_by_name,
        },
      }));
      setDirtyTabs((prev) => ({ ...prev, [activeTabKey]: false }));
      toast.success(`${activeTabObj?.label || 'Schedule'} saved successfully`);

      if (data.warnings && data.warnings.length > 0) {
        data.warnings.slice(0, 3).forEach((w) => toast(w.message));
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save schedule');
    } finally {
      setSaving(false);
    }
  };

  // Single-pass O(N) soft clash detection (rooms + examiners)
  const { roomClashes, examinerClashes, conflictGuideIds } = useMemo(() => {
    const rooms = [];
    const examiners = [];
    const conflicts = new Set();
    const roomSlotMap = new Map();
    const examinerSlotMap = new Map();

    for (const g of guides) {
      const r = currentSchedule.rows[g.guide_id];
      if (!r || !r.date || !r.time_text) continue;

      const normDate = r.date.trim();
      const normTime = r.time_text.trim().toLowerCase();

      if (r.room_no && r.room_no.trim()) {
        const key = `${r.room_no.trim().toLowerCase()}__${normDate}__${normTime}`;
        if (roomSlotMap.has(key)) {
          const other = roomSlotMap.get(key);
          conflicts.add(other.guide_id);
          conflicts.add(g.guide_id);
          rooms.push({
            room: r.room_no,
            date: r.date,
            time: r.time_text,
            guides: [other.guide_name, g.guide_name],
          });
        } else {
          roomSlotMap.set(key, g);
        }
      }

      if (r.examiner_name && r.examiner_name.trim()) {
        const key = `${r.examiner_name.trim().toLowerCase()}__${normDate}__${normTime}`;
        if (examinerSlotMap.has(key)) {
          const other = examinerSlotMap.get(key);
          conflicts.add(other.guide_id);
          conflicts.add(g.guide_id);
          examiners.push({
            examiner: r.examiner_name,
            date: r.date,
            time: r.time_text,
            guides: [other.guide_name, g.guide_name],
          });
        } else {
          examinerSlotMap.set(key, g);
        }
      }
    }

    return { roomClashes: rooms, examinerClashes: examiners, conflictGuideIds: conflicts };
  }, [guides, currentSchedule.rows]);

  // Filtered guides for instant search without mutating underlying state
  const visibleGuides = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return guides;
    return guides.filter((g) => {
      const row = currentSchedule.rows[g.guide_id] || {};
      return (
        g.guide_name.toLowerCase().includes(q) ||
        (row.examiner_name || '').toLowerCase().includes(q) ||
        (row.room_no || '').toLowerCase().includes(q) ||
        g.group_codes.some((c) => c.toLowerCase().includes(q)) ||
        g.group_nos.some((n) => String(n).toLowerCase().includes(q))
      );
    });
  }, [guides, currentSchedule.rows, searchQuery]);

  // Dynamic import PDF generation (keeps initial route bundle lean)
  const handleDownloadPdf = async () => {
    if (guides.length === 0) {
      toast.error('No guide records available to generate PDF');
      return;
    }

    const toastId = toast.loading('Generating presentation schedule PDF...');
    try {
      const [jspdfModule, autoTableModule] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
      ]);
      const jsPDF = jspdfModule.jsPDF || jspdfModule.default;
      const autoTable = autoTableModule.default || autoTableModule.autoTable || autoTableModule;

      const doc = new jsPDF({
        orientation: 'portrait',
        unit: 'pt',
        format: 'a4',
      });

      const pageWidth = doc.internal.pageSize.getWidth();
      const margin = 36;

      // Notice Header
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.setTextColor(30, 45, 90);
      doc.text('M.E.S. Wadia College of Engineering, Pune-01', pageWidth / 2, 45, { align: 'center' });

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(30, 45, 90);
      doc.text('Department of Computer Engineering', pageWidth / 2, 62, { align: 'center' });

      // Title & Academic Year
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(26, 31, 54);
      const scheduleTitle = currentSchedule.title || activeTabObj?.defaultTitle || 'BE Project Presentation Schedule';
      doc.text(scheduleTitle.toUpperCase(), pageWidth / 2, 82, { align: 'center' });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(70, 80, 95);
      doc.text(`Academic Year: ${academicYear}`, pageWidth / 2, 96, { align: 'center' });

      doc.setDrawColor(212, 208, 200);
      doc.setLineWidth(1);
      doc.line(margin, 105, pageWidth - margin, 105);

      const firstRow = currentSchedule.rows[guides[0]?.guide_id] || {};
      const allSameDateTime =
        guides.length > 0 &&
        Boolean(firstRow.date && firstRow.time_text) &&
        guides.every((g) => {
          const r = currentSchedule.rows[g.guide_id] || {};
          return r.date === firstRow.date && r.time_text === firstRow.time_text;
        });

      const combinedDateTimeText = allSameDateTime
        ? `${formatWeekdayDate(firstRow.date)}\n${firstRow.time_text}`
        : '';

      const tableRows = guides.map((g, idx) => {
        const r = currentSchedule.rows[g.guide_id] || {};
        const srNo = String(idx + 1);
        const guideName = g.guide_name || '—';
        const examinerName = r.examiner_name || '—';
        const groupNos = (g.group_nos || []).join(', ') || '—';
        const roomNo = r.room_no || '—';
        const rowDateTime = r.date
          ? `${formatWeekdayDate(r.date)} ${r.time_text || ''}`.trim()
          : (r.time_text || '—');

        if (allSameDateTime) {
          if (idx === 0) {
            return [
              srNo,
              guideName,
              examinerName,
              groupNos,
              roomNo,
              {
                content: combinedDateTimeText,
                rowSpan: guides.length,
                styles: { valign: 'middle', halign: 'center' },
              },
            ];
          }
          return [srNo, guideName, examinerName, groupNos, roomNo];
        }

        return [srNo, guideName, examinerName, groupNos, roomNo, rowDateTime];
      });

      autoTable(doc, {
        startY: 115,
        margin: { left: margin, right: margin },
        head: [['Sr. No.', 'Name of the project guide', 'Assign Examiner', 'Group nos.', 'Room no.', 'Date and time']],
        body: tableRows,
        theme: 'plain',
        headStyles: {
          fillColor: [245, 243, 238],
          textColor: [30, 45, 90],
          fontStyle: 'bold',
          fontSize: 8.5,
          lineColor: [212, 208, 200],
          lineWidth: 0.5,
          halign: 'left',
        },
        bodyStyles: {
          textColor: [26, 31, 54],
          fontSize: 8,
          lineColor: [212, 208, 200],
          lineWidth: 0.5,
          cellPadding: 6,
          halign: 'left',
        },
        columnStyles: {
          0: { cellWidth: 28, halign: 'center' },
          1: { cellWidth: 110 },
          2: { cellWidth: 110 },
          3: { cellWidth: 70 },
          4: { cellWidth: 65 },
          5: { cellWidth: 140 },
        },
      });

      doc.save(`${scheduleTitle.replace(/\s+/g, '_')}_Notice.pdf`);
      toast.success('PDF downloaded successfully', { id: toastId });
    } catch (err) {
      console.error('PDF generation error:', err);
      toast.error('Failed to generate PDF', { id: toastId });
    }
  };

  const handleAcademicYearChange = (nextYear) => {
    if (hasAnyDirty) {
      const ok = window.confirm('You have unsaved schedule changes. Switch academic year without saving?');
      if (!ok) return;
    }
    setLocalAcademicYear(nextYear);
  };

  const lastSavedText = currentSchedule.updated_at
    ? `Last saved ${new Date(currentSchedule.updated_at).toLocaleString('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
      })}${currentSchedule.updated_by_name ? ` by ${currentSchedule.updated_by_name}` : ''}`
    : 'Not saved yet';

  if (loading) {
    return (
      <div className={embedded ? 'py-12 text-center' : 'p-8 max-w-6xl mx-auto text-left'}>
        <p className="text-xs text-slate-500 font-medium">Loading BE project presentation schedules...</p>
      </div>
    );
  }

  return (
    <div className={embedded ? 'space-y-5 text-left' : 'p-6 max-w-6xl mx-auto space-y-6 text-left'}>
      {/* Page Header (standalone mode only) */}
      {!embedded && (
        <div className="border-b border-[#D4D0C8] pb-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <button
              type="button"
              onClick={() => navigate(backPath)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#1E2D5A] bg-white border border-[#D4D0C8] rounded hover:bg-slate-50 transition-colors shrink-0 mt-0.5"
              title="Back to BE Project Governance"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
              </svg>
              Back
            </button>
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                BE Project Coordination &bull; M.E.S. Wadia College of Engineering
              </span>
              <h1 className="text-xl font-bold text-[#1E2D5A] mt-0.5">
                Schedule presentation
              </h1>
              <p className="text-xs text-slate-600 mt-1">
                Department notice schedule for BE project presentations. Values stay keyed to the assigned guide.
              </p>
            </div>
          </div>

          {/* Academic Year selector */}
          <div className="flex items-center gap-2">
            <label htmlFor="be-ay-select" className="text-xs font-medium text-slate-600">
              Academic Year:
            </label>
            <select
              id="be-ay-select"
              value={academicYear}
              onChange={(e) => handleAcademicYearChange(e.target.value)}
              className="border border-[#D4D0C8] rounded px-3 py-1.5 text-xs bg-white font-medium focus:outline-none focus:ring-1 focus:ring-[#1E2D5A]"
            >
              <option value="2026-27">2026-27 (Current)</option>
              <option value="2025-26">2025-26</option>
              <option value="2024-25">2024-25</option>
            </select>
          </div>
        </div>
      )}

      {/* Warnings & Notices */}
      {unassignedGroups.length > 0 && (
        <div className="p-3 bg-amber-50 border border-amber-300 rounded text-xs text-amber-900 font-medium">
          Groups without an assigned guide ({unassignedGroups.length}):{' '}
          {unassignedGroups.map((u) => u.group_code).join(', ')}
        </div>
      )}

      {(roomClashes.length > 0 || examinerClashes.length > 0) && (
        <div className="p-3 bg-amber-50 border border-amber-300 rounded text-xs text-amber-900 space-y-1">
          <p className="font-bold">Schedule soft warnings (conflicts detected):</p>
          {roomClashes.map((c, i) => (
            <p key={`rc-${i}`}>
              Room &quot;{c.room}&quot; is used by multiple guides ({c.guides.join(' &amp; ')}) on {formatWeekdayDate(c.date)} ({c.time}).
            </p>
          ))}
          {examinerClashes.map((c, i) => (
            <p key={`ec-${i}`}>
              Examiner &quot;{c.examiner}&quot; is assigned to multiple guides ({c.guides.join(' &amp; ')}) on {formatWeekdayDate(c.date)} ({c.time}).
            </p>
          ))}
        </div>
      )}

      {/* Stage / Presentation Tabs */}
      <div className="border-b border-[#D4D0C8] flex items-center gap-2 overflow-x-auto">
        {tabs.map((tab) => {
          const isActive = activeTabKey === tab.key;
          const isTabDirty = Boolean(dirtyTabs[tab.key]);
          return (
            <button
              key={tab.key}
              id={`tab-be-schedule-${tab.key}`}
              type="button"
              onClick={() => {
                if (isCurrentDirty && tab.key !== activeTabKey) {
                  const proceed = window.confirm('You have unsaved changes in the current tab. Switch tabs anyway?');
                  if (!proceed) return;
                }
                setActiveTabKey(tab.key);
              }}
              className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                isActive
                  ? 'border-[#1E2D5A] text-[#1E2D5A] bg-white'
                  : 'border-transparent text-slate-500 hover:text-[#1E2D5A]'
              }`}
            >
              <span>{tab.label}</span>
              {isTabDirty && <span className="w-1.5 h-1.5 rounded-full bg-amber-500" title="Unsaved changes" />}
            </button>
          );
        })}
      </div>

      {/* Main Schedule Content */}
      {guides.length === 0 ? (
        <div className="p-12 text-center text-xs text-slate-500 border border-[#D4D0C8] rounded bg-white">
          No BE project groups with assigned guides found for AY {academicYear}.
        </div>
      ) : (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="p-4 bg-white border border-[#D4D0C8] rounded space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
              <div className="flex-1 max-w-md">
                <label htmlFor="be-schedule-title-input" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Editable schedule title (for department notice &amp; PDF)
                </label>
                <input
                  id="be-schedule-title-input"
                  type="text"
                  value={currentSchedule.title}
                  onChange={(e) => handleTitleChange(e.target.value)}
                  className="w-full text-xs p-2 border border-[#D4D0C8] rounded focus:border-[#1E2D5A] focus:outline-none"
                  placeholder="e.g. BE Project Internal Presentation Schedule"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {copySourceTab && (
                  <Button
                    id="btn-be-copy-presentation"
                    variant="secondary"
                    onClick={handleCopyFromTab}
                  >
                    Copy from {copySourceTab.label}
                  </Button>
                )}

                {hasStagePanelMentors && (
                  <Button
                    id="btn-sync-panel-mentors"
                    variant="secondary"
                    onClick={handleSyncPanelMentors}
                    title="Pull assigned Panel Mentors from Panel Matrix into Assign Examiner"
                  >
                    Sync Panel Mentors
                  </Button>
                )}

                <Button
                  id="btn-be-download-pdf"
                  variant="secondary"
                  onClick={handleDownloadPdf}
                >
                  Download PDF
                </Button>
                <Button
                  id="btn-be-save-schedule"
                  variant="primary"
                  onClick={handleSave}
                  disabled={saving}
                  disabledReason={saving ? 'Saving...' : ''}
                >
                  {saving ? 'Saving...' : 'Save schedule'}
                </Button>
              </div>
            </div>

            {/* Bulk Date & Time Setter + Quick Search */}
            <div className="pt-3 border-t border-[#D4D0C8] flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-wrap">
                <span className="font-semibold text-slate-700">Set date and time for all rows:</span>
                <div className="flex items-center gap-2">
                  <input
                    id="be-bulk-date-input"
                    type="date"
                    value={bulkDate}
                    onChange={(e) => setBulkDate(e.target.value)}
                    className="border border-[#D4D0C8] rounded px-2.5 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-[#1E2D5A]"
                    title="Choose bulk date"
                  />
                  {bulkDate && (
                    <span className="text-[11px] text-[#1E2D5A] font-medium font-mono">
                      {formatWeekdayDate(bulkDate)}
                    </span>
                  )}
                </div>
                <input
                  id="be-bulk-time-input"
                  type="text"
                  placeholder="e.g. 9:00 AM onwards"
                  value={bulkTime}
                  onChange={(e) => setBulkTime(e.target.value)}
                  className="border border-[#D4D0C8] rounded px-2.5 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-[#1E2D5A] w-48"
                />
                <Button
                  id="btn-be-apply-all-rows"
                  variant="secondary"
                  onClick={handleApplyToAllRows}
                  className="min-h-[36px] py-1.5"
                >
                  Apply to all rows
                </Button>
              </div>

              <div className="relative w-full lg:w-64">
                <input
                  type="text"
                  placeholder="Filter guide, group no., room..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full border border-[#D4D0C8] rounded px-3 py-1.5 pr-7 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-[#1E2D5A]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 text-xs font-bold"
                    title="Clear filter"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>

            {/* Last saved indicator */}
            <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
              <span>
                {lastSavedText} &bull; {guides.length} guide{guides.length === 1 ? '' : 's'}
              </span>
              {isCurrentDirty && (
                <span className="text-amber-700 font-semibold">
                  You have unsaved changes
                </span>
              )}
            </div>
          </div>

          {/* Single shared datalist for all rows (avoids duplicating N * M option nodes) */}
          <datalist id="be-examiners-list">
            {facultyList.map((f) => (
              <option key={f.id} value={f.name}>
                {f.department ? `${f.name} (${f.department})` : f.name}
              </option>
            ))}
          </datalist>

          {/* Department Notice Table */}
          <div className="border border-[#D4D0C8] rounded overflow-x-auto bg-white">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-[#D4D0C8] bg-slate-50 text-[#1E2D5A] font-bold">
                  <th className="p-3 w-14 text-center border-r border-[#D4D0C8]">Sr. No.</th>
                  <th className="p-3 border-r border-[#D4D0C8] w-52">Name of the project guide</th>
                  <th className="p-3 border-r border-[#D4D0C8] w-64">Assign Examiner</th>
                  <th className="p-3 border-r border-[#D4D0C8] w-36">Group nos.</th>
                  <th className="p-3 border-r border-[#D4D0C8] w-40">Room no.</th>
                  <th className="p-3">Date and time</th>
                </tr>
              </thead>
              <tbody>
                {visibleGuides.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-xs text-slate-500">
                      No matching guides or groups for &quot;{searchQuery}&quot;.
                    </td>
                  </tr>
                ) : (
                  visibleGuides.map((g, idx) => {
                    const row = currentSchedule.rows[g.guide_id] || {
                      room_no: '',
                      date: '',
                      time_text: '',
                      examiner_name: '',
                      examiner_faculty_id: null,
                    };
                    return (
                      <ScheduleRow
                        key={g.guide_id}
                        index={idx}
                        guide={g}
                        row={row}
                        hasConflict={conflictGuideIds.has(g.guide_id)}
                        isFromPanelMatrix={Boolean(row._fromPanelMatrix)}
                        onRowChange={handleRowChange}
                        onExaminerChange={handleExaminerChange}
                      />
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
