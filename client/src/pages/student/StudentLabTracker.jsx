import React, { useEffect, useState, useCallback } from 'react';
import toast from 'react-hot-toast';
import api from '../../api/axios';

const MAX_PDF_BYTES = 10 * 1024 * 1024;

export default function StudentLabTracker() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  // Upload modal state
  const [uploadTask, setUploadTask] = useState(null); // { subjectName, task }
  const [pdfFile, setPdfFile] = useState(null);
  const [submissionUrl, setSubmissionUrl] = useState('');
  const [studentNote, setStudentNote] = useState('');
  const [handwrittenConfirmed, setHandwrittenConfirmed] = useState(false);
  const [uploading, setUploading] = useState(false);

  const loadOverview = useCallback(() => {
    api.get('/lab-tracker/student/overview?semester=5&academic_year=2026-27')
      .then(res => setData(res.data))
      .catch(err => toast.error(err.response?.data?.error || 'Could not load lab & term-work tracker'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const openUploadModal = (lab, task) => {
    setUploadTask({ subjectName: `${lab.subject_code} — ${lab.subject_name}`, task });
    setPdfFile(null);
    setSubmissionUrl(task.submission_url || '');
    setStudentNote(task.student_note || '');
    setHandwrittenConfirmed(false);
  };

  const handleFilePick = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) {
      toast.error('Only PDF (.pdf) files are allowed');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      toast.error('PDF exceeds the 10 MB size limit');
      e.target.value = '';
      return;
    }
    setPdfFile(file);
  };

  const handleUploadSubmit = async (e) => {
    e.preventDefault();
    if (!uploadTask) return;
    const isDriveMode = data?.storageMode === 'drive_link';
    if (!pdfFile && !isDriveMode) return toast.error('Choose your handwritten PDF file first');
    if (isDriveMode && !pdfFile && !/^https?:\/\/\S+$/i.test(submissionUrl.trim())) {
      return toast.error('Paste a valid Google Drive / OneDrive PDF link (https://...)');
    }
    if (!handwrittenConfirmed) return toast.error('Confirm that the submission contains your handwritten work');

    const fd = new FormData();
    if (pdfFile) fd.append('file', pdfFile);
    fd.append('submission_url', submissionUrl.trim());
    fd.append('student_note', studentNote.trim());

    setUploading(true);
    try {
      const res = await api.post(`/lab-tracker/student/tasks/${uploadTask.task.task_id}/submit`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      toast.success(
        res.data?.submission?.handwriting_note || 'Submission uploaded for faculty review!'
      );
      setUploadTask(null);
      loadOverview();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Upload failed — verify your handwritten PDF or link');
    } finally {
      setUploading(false);
    }
  };

  const openUploadedPdf = async (submissionId) => {
    try {
      const res = await api.get(`/lab-tracker/submissions/${submissionId}/file`, { responseType: 'blob' });
      const contentType = res.headers?.['content-type'] || '';
      if (contentType.includes('application/json')) {
        const text = await res.data.text();
        const json = JSON.parse(text);
        if (json.redirectUrl) {
          window.open(json.redirectUrl, '_blank', 'noopener,noreferrer');
          return;
        }
      }
      const blobUrl = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      window.open(blobUrl, '_blank', 'noopener,noreferrer');
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not open uploaded PDF');
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-sm text-draft">Loading your lab progress &amp; Term Work breakdown...</div>;
  }

  if (!data) {
    return <div className="p-8 text-center text-sm text-draft">No lab records available.</div>;
  }

  const { student, labs } = data;
  const totalOverdue = labs.reduce((sum, l) => sum + (l.breakdown.overdue_count || 0), 0);
  const totalTasks = labs.reduce((sum, l) => sum + l.breakdown.tasks.length, 0);
  const totalDone = labs.reduce((sum, l) => sum + l.breakdown.tasks.filter(t => t.status === 'CHECKED').length, 0);
  const totalSubmitted = labs.reduce((sum, l) => sum + l.breakdown.tasks.filter(t => t.status === 'SUBMITTED').length, 0);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-5 border-b border-rule">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl sm:text-3xl font-serif font-bold text-ink">Lab Work &amp; Term-Work Tracker</h1>
            <span className="px-2.5 py-0.5 text-xs font-mono font-bold bg-navy text-white rounded-sm">
              Batch {student.lab_batch}
            </span>
          </div>
          <p className="text-sm text-draft mt-1">
            {student.name} · PRN {student.university_prn || student.enrollment_no} · {student.division} · Upload Handwritten PDFs (Max 10 MB) &amp; Track TW Marks
          </p>
        </div>

        <div className="flex gap-3 text-center">
          <div className="panel px-3.5 py-2">
            <span className="block text-2xs uppercase text-draft">Checked</span>
            <span className="font-mono text-lg font-bold text-pass">{totalDone} / {totalTasks}</span>
          </div>
          <div className="panel px-3.5 py-2">
            <span className="block text-2xs uppercase text-draft">In Review</span>
            <span className="font-mono text-lg font-bold text-navy">{totalSubmitted}</span>
          </div>
          <div className="panel px-3.5 py-2">
            <span className="block text-2xs uppercase text-draft">Overdue</span>
            <span className={`font-mono text-lg font-bold ${totalOverdue > 0 ? 'text-fail' : 'text-ink'}`}>
              {totalOverdue}
            </span>
          </div>
        </div>
      </div>

      {/* Per Lab Cards */}
      <div className="space-y-6">
        {labs.map(lab => {
          const b = lab.breakdown;
          return (
            <div key={lab.subject_id} className="panel overflow-hidden">
              <div className="p-5 border-b border-rule bg-paper/50 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-navy">{lab.subject_code}</span>
                    <span className="text-2xs text-draft">· {lab.credits} Credits</span>
                  </div>
                  <h2 className="text-lg font-bold text-ink mt-0.5">{lab.subject_name}</h2>
                </div>

                {/* Transparent TW Pill Breakdown */}
                <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                  <span className="px-2.5 py-1 bg-surface border border-rule rounded-sm">
                    Att: <strong>{b.attendance.marks}</strong>/{b.attendance.max}
                  </span>
                  <span className="px-2.5 py-1 bg-surface border border-rule rounded-sm">
                    Exp: <strong>{b.experiments.marks}</strong>/{b.experiments.max}
                  </span>
                  <span className="px-2.5 py-1 bg-surface border border-rule rounded-sm">
                    Assg: <strong>{b.assignments.marks}</strong>/{b.assignments.max}
                  </span>
                  <span className="px-2.5 py-1 bg-surface border border-rule rounded-sm">
                    Timely: <strong>{b.timely.marks}</strong>/{b.timely.max}
                  </span>
                  <span className="px-3 py-1 bg-navy text-white font-bold rounded-sm">
                    Projected TW: {b.projected_total_tw} / {b.max_total_tw}
                  </span>
                  {lab.official_tw_marks !== null && (
                    <span className="px-2.5 py-1 bg-green-50 text-pass border border-pass font-bold rounded-sm">
                      Official: {lab.official_tw_marks} ({lab.exam_mark_status})
                    </span>
                  )}
                </div>
              </div>

              {b.tasks.length === 0 ? (
                <div className="p-5 text-xs text-draft">
                  No experiments or assignments uploaded yet by your batch instructor for {student.division}.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-paper border-b border-rule text-left text-draft uppercase text-2xs">
                        <th className="p-3">Task</th>
                        <th className="p-3">Title</th>
                        <th className="p-3">{student.lab_batch} Deadline</th>
                        <th className="p-3">Submission</th>
                        <th className="p-3 text-center">Status</th>
                        <th className="p-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule">
                      {b.tasks.map(t => (
                        <tr key={t.task_id} className="hover:bg-paper/40">
                          <td className="p-3 font-mono font-bold text-navy whitespace-nowrap">
                            {t.task_type === 'EXPERIMENT' ? `EXP ${t.task_no}` : `ASSG ${t.task_no}`}
                          </td>
                          <td className="p-3 font-medium text-ink">
                            {t.title}
                            {t.remarks && (
                              <p className="text-2xs text-maroon mt-0.5">Faculty remark: {t.remarks}</p>
                            )}
                          </td>
                          <td className="p-3 font-mono text-draft whitespace-nowrap">{t.due_date || '—'}</td>
                          <td className="p-3">
                            {t.file_name ? (
                              <div className="space-y-0.5">
                                {t.submission_url && (!t.file_size || t.file_size === 0) ? (
                                  <a
                                    href={t.submission_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-navy font-semibold hover:underline text-left block"
                                  >
                                    {t.file_name} ↗
                                  </a>
                                ) : (
                                  <button
                                    onClick={() => openUploadedPdf(t.submission_id)}
                                    className="text-navy font-semibold hover:underline text-left"
                                  >
                                    {t.file_name}
                                  </button>
                                )}
                                <p className="text-2xs text-draft">
                                  {t.submitted_date} · {t.is_on_time !== false ? 'On Time' : 'Late'}
                                  {t.marks_obtained !== null ? ` · Marks: ${t.marks_obtained}/${t.max_marks}` : ''}
                                </p>
                              </div>
                            ) : (
                              <span className="text-draft">Not uploaded</span>
                            )}
                          </td>
                          <td className="p-3 text-center whitespace-nowrap">
                            {t.status === 'CHECKED' ? (
                              <span className={`px-2 py-0.5 text-2xs font-bold rounded-sm border ${
                                t.is_on_time !== false
                                  ? 'bg-green-50 text-pass border-pass'
                                  : 'bg-amber-50 text-pending border-pending'
                              }`}>
                                {t.is_on_time !== false ? 'Checked On Time' : 'Checked Late'}
                              </span>
                            ) : t.status === 'SUBMITTED' ? (
                              <span className="px-2 py-0.5 text-2xs font-bold rounded-sm bg-blue-50 text-navy border border-navy">
                                Uploaded · Awaiting Check
                              </span>
                            ) : t.status === 'RETURNED' ? (
                              <span className="px-2 py-0.5 text-2xs font-bold rounded-sm bg-red-50 text-fail border border-fail">
                                Returned · Resubmit
                              </span>
                            ) : t.is_overdue ? (
                              <span className="px-2 py-0.5 text-2xs font-bold rounded-sm bg-red-50 text-fail border border-fail">
                                Overdue
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 text-2xs font-medium rounded-sm bg-paper text-draft border border-rule">
                                Pending
                              </span>
                            )}
                          </td>
                          <td className="p-3 text-right whitespace-nowrap">
                            {t.status !== 'CHECKED' ? (
                              <button
                                onClick={() => openUploadModal(lab, t)}
                                className="px-3 py-1.5 text-2xs font-semibold bg-navy text-white hover:bg-ink rounded-sm"
                              >
                                {t.status === 'SUBMITTED' ? 'Replace PDF' : 'Upload PDF'}
                              </button>
                            ) : (
                              <span className="text-2xs font-mono text-pass font-bold">Locked ✓</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Handwritten PDF Upload Modal */}
      {uploadTask && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <form onSubmit={handleUploadSubmit} className="panel p-6 w-full max-w-lg space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-ink">Upload Handwritten Submission</h3>
                <p className="text-xs text-draft mt-0.5">
                  {uploadTask.subjectName} · {uploadTask.task.task_type} {uploadTask.task.task_no}: {uploadTask.task.title}
                </p>
              </div>
              <button type="button" onClick={() => setUploadTask(null)} className="text-xs px-2 py-1 border border-rule rounded-sm text-draft">
                Close
              </button>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-200 rounded-sm text-xs text-ink space-y-1">
              <p className="font-bold text-navy">Submission Rules (Automatically Verified):</p>
              <ul className="list-disc pl-4 space-y-0.5 text-draft">
                <li><strong>Format:</strong> PDF only (<code>.pdf</code>), maximum <strong>10 MB</strong>.</li>
                <li><strong>Handwritten Only:</strong> Upload clear scanned photos of handwritten pages (Adobe Scan / Microsoft Lens / CamScanner). Typed Word/Docs/AI text PDFs are automatically rejected.</li>
                <li><strong>Deadline ({student.lab_batch}):</strong> {uploadTask.task.due_date || 'No deadline set'}</li>
              </ul>
            </div>

            <div className="text-sm">
              <label className="block text-xs font-semibold text-ink mb-1">
                {data?.storageMode === 'drive_link'
                  ? 'Upload PDF (optional in Drive-Link Mode)'
                  : 'Select Scanned Handwritten PDF *'}
              </label>
              <input
                required={data?.storageMode !== 'drive_link'}
                type="file"
                accept=".pdf,application/pdf"
                onChange={handleFilePick}
                className="w-full text-xs border border-rule p-2 rounded-sm bg-surface"
              />
              {pdfFile && (
                <p className="text-2xs font-mono text-pass mt-1">
                  Selected: {pdfFile.name} ({(pdfFile.size / (1024 * 1024)).toFixed(2)} MB)
                </p>
              )}
            </div>

            <div className="text-sm">
              <label className="block text-xs text-draft mb-1">
                {data?.storageMode === 'drive_link'
                  ? 'Google Drive / OneDrive Handwritten PDF Link *'
                  : 'Optional Code / Output Link (GitHub / Colab)'}
              </label>
              <input
                required={data?.storageMode === 'drive_link' && !pdfFile}
                type="url"
                value={submissionUrl}
                onChange={e => setSubmissionUrl(e.target.value)}
                placeholder={data?.storageMode === 'drive_link' ? 'https://drive.google.com/file/d/...' : 'https://github.com/...'}
                className="w-full px-3 py-1.5 text-xs border border-rule rounded-sm"
              />
            </div>

            <div className="text-sm">
              <label className="block text-xs text-draft mb-1">Note for Instructor (optional)</label>
              <input
                type="text"
                value={studentNote}
                onChange={e => setStudentNote(e.target.value)}
                placeholder="Any comment on practical output or viva..."
                className="w-full px-3 py-1.5 text-xs border border-rule rounded-sm"
              />
            </div>

            <label className="flex items-start gap-2 text-xs text-ink cursor-pointer">
              <input
                type="checkbox"
                checked={handwrittenConfirmed}
                onChange={e => setHandwrittenConfirmed(e.target.checked)}
                className="mt-0.5"
              />
              <span>I confirm this PDF contains my own scanned handwritten practical/assignment pages (not typed or copy-pasted text).</span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setUploadTask(null)} className="px-4 py-2 text-xs border border-rule rounded-sm">
                Cancel
              </button>
              <button
                type="submit"
                disabled={uploading}
                className="px-4 py-2 text-xs font-semibold bg-navy text-white hover:bg-ink rounded-sm disabled:opacity-50"
              >
                {uploading ? 'Verifying & Uploading...' : 'Verify Handwritten PDF & Submit'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
