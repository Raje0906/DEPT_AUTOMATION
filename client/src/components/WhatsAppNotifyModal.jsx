import React, { useState, useEffect } from 'react';
import api from '../api/axios';
import toast from 'react-hot-toast';

function WhatsAppPreviewBubble({ title, message, author }) {
  return (
    <div className="p-3 bg-[#EFEAE2] rounded-lg border border-emerald-300/60 shadow-2xs">
      <p className="text-[10px] font-bold text-emerald-950 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
        <span>💬</span> WhatsApp Message Format Preview:
      </p>
      <div className="bg-white p-3 rounded-lg shadow-xs text-xs font-sans text-slate-800 space-y-2 border-l-4 border-emerald-600">
        <p className="font-bold text-slate-900">
          📢 *DEPARTMENT NOTICE: {(title || 'DEPARTMENT ALERT').toUpperCase()}*
        </p>
        <p className="whitespace-pre-wrap leading-relaxed text-slate-800">
          {message}
        </p>
        <p className="font-bold text-slate-900 pt-1">
          — *{author || 'Dr.(Mrs.) N. F. Shaikh'}*
        </p>
      </div>
    </div>
  );
}

export default function WhatsAppNotifyModal({ isOpen, onClose }) {
  const [status, setStatus] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [students, setStudents] = useState([]);
  const [selectedRecipient, setSelectedRecipient] = useState('ALL'); // 'ALL' or enrollment_no
  const [type, setType] = useState('custom'); // 'custom', 'defaulter', 'result'
  
  // Custom message state
  const [customTitle, setCustomTitle] = useState('DEPARTMENT ALERT');
  const [customAuthor, setCustomAuthor] = useState('Dr.(Mrs.) N. F. Shaikh');
  const [customMsg, setCustomMsg] = useState('Reminder from Department: Please report to the seminar hall for your project review tomorrow.');
  
  // Defaulter state
  const [defaulterGeneral, setDefaulterGeneral] = useState(true);
  const [defaulterTitle, setDefaulterTitle] = useState('MONTHLY ATTENDANCE DEFAULTER NOTICE (<75%)');
  const [defaulterGeneralMsg, setDefaulterGeneralMsg] = useState(
    'Dear Students, the monthly attendance defaulter list (<75%) has been updated on the portal. Defaulter students must complete remedial tasks and report to their Class Teacher / Mentor immediately to sign the undertaking.'
  );
  const [defaulterPercent, setDefaulterPercent] = useState('64.5');
  const [subjectShortfall, setSubjectShortfall] = useState('CNS (52%), DBMS (60%)');

  // Result state
  const [resultSem, setResultSem] = useState('5');
  const [resultGeneral, setResultGeneral] = useState(true);
  const [resultTitle, setResultTitle] = useState('SEMESTER 5 EXAM RESULTS PUBLISHED');
  const [resultGeneralMsg, setResultGeneralMsg] = useState(
    'Dear Students, Semester 5 examination results are now published! Log in to the Department Automation Portal to view your subject grades, SGPA, and download your statement of marks.'
  );
  const [resultSgpa, setResultSgpa] = useState('8.45');
  const [resultStatus, setResultStatus] = useState('FIRST CLASS WITH DISTINCTION');

  const [sending, setSending] = useState(false);
  const [lastResult, setLastResult] = useState(null);

  const fetchStatus = async () => {
    setLoadingStatus(true);
    try {
      const res = await api.get('/notifications/whatsapp/status');
      setStatus(res.data);
    } catch (err) {
      console.error('Failed to get status:', err);
    } finally {
      setLoadingStatus(false);
    }
  };

  const fetchStudents = async () => {
    try {
      const res = await api.get('/notifications/whatsapp/students');
      if (res.data?.students) {
        setStudents(res.data.students);
      }
    } catch (err) {
      console.error('Failed to fetch test students:', err);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchStatus();
      fetchStudents();
      setLastResult(null);
    }
  }, [isOpen]);

  // Auto-poll connection status while modal is open and awaiting QR scan / 515 reconnect
  useEffect(() => {
    if (!isOpen || status?.isConnected) return undefined;
    const intervalId = setInterval(() => {
      api.get('/notifications/whatsapp/status')
        .then((res) => setStatus(res.data))
        .catch(() => {});
    }, 2500);
    return () => clearInterval(intervalId);
  }, [isOpen, status?.isConnected]);

  const handleInit = async () => {
    try {
      toast.loading('Initializing WhatsApp...', { id: 'wa-init' });
      await api.post('/notifications/whatsapp/init');
      toast.success('WhatsApp initialized. Check QR in terminal or below.', { id: 'wa-init' });
      setTimeout(fetchStatus, 2000);
    } catch (err) {
      toast.error('Init failed: ' + (err.response?.data?.error || err.message), { id: 'wa-init' });
    }
  };

  const handleSend = async () => {
    setSending(true);
    setLastResult(null);

    try {
      let res;
      const effectiveDefaulterGeneral = selectedRecipient === 'ALL' || defaulterGeneral;
      const effectiveResultGeneral = selectedRecipient === 'ALL' || resultGeneral;

      if (selectedRecipient === 'ALL') {
        // General broadcast message to all whitelisted recipients
        let title = customTitle || 'Department Alert';
        let body = customMsg;
        if (type === 'defaulter') {
          title = defaulterTitle || 'Monthly Attendance Defaulter Notice (<75%)';
          body = defaulterGeneralMsg;
        } else if (type === 'result') {
          title = resultTitle || `Semester ${resultSem} Exam Results Published`;
          body = resultGeneralMsg;
        }

        res = await api.post('/notifications/whatsapp/broadcast', {
          title,
          message: body,
          author: customAuthor || 'Dr.(Mrs.) N. F. Shaikh',
        });
        toast.success(`General broadcast dispatched to all whitelisted recipients!`);
      } else {
        // Specific whitelisted recipient
        if (type === 'custom' || (type === 'defaulter' && effectiveDefaulterGeneral) || (type === 'result' && effectiveResultGeneral)) {
          const title = type === 'defaulter'
            ? (defaulterTitle || 'Monthly Attendance Defaulter Notice (<75%)')
            : type === 'result'
            ? (resultTitle || `Semester ${resultSem} Exam Results Published`)
            : (customTitle || 'Department Alert');
          const body = type === 'defaulter'
            ? defaulterGeneralMsg
            : type === 'result'
            ? resultGeneralMsg
            : customMsg;
          res = await api.post('/notifications/whatsapp/send-notice', {
            enrollment_no: selectedRecipient,
            title,
            message: body,
            author: customAuthor || 'Dr.(Mrs.) N. F. Shaikh',
          });
        } else if (type === 'defaulter') {
          res = await api.post('/notifications/whatsapp/send-defaulter', {
            enrollment_no: selectedRecipient,
            overallPercentage: parseFloat(defaulterPercent),
            shortfalls: [
              { code: subjectShortfall || 'Shortfalls', percentage: defaulterPercent, attended: 'Low', total: 'Mandatory' }
            ],
          });
        } else if (type === 'result') {
          res = await api.post('/notifications/whatsapp/send-result', {
            enrollment_no: selectedRecipient,
            semester: parseInt(resultSem, 10),
            sgpa: parseFloat(resultSgpa),
            resultStatus,
          });
        }
        toast.success(`Notification delivered to ${selectedRecipient}!`);
      }

      setLastResult({ success: true, data: res.data });
    } catch (err) {
      const errMsg = err.response?.data?.error || err.message || 'Send failed';
      toast.error(errMsg);
      setLastResult({ success: false, error: errMsg });
      fetchStatus();
    } finally {
      setSending(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-150">
      <div className="bg-white rounded-xl shadow-2xl border border-gray-200 w-full max-w-xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="bg-linear-to-r from-emerald-700 to-teal-800 text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-2xl shadow-inner">
              💬
            </div>
            <div>
              <h2 className="font-bold text-base tracking-wide flex items-center gap-2">
                WhatsApp Notification Center
                <span className="text-[10px] uppercase font-mono px-2 py-0.5 rounded-full bg-emerald-950/60 text-emerald-200 border border-emerald-500/30">
                  Baileys Engine
                </span>
              </h2>
              <p className="text-xs text-emerald-100">
                Test Dispatcher (Restricted to 4 Approved Students)
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-white/80 hover:text-white p-1 rounded hover:bg-white/10 transition-colors text-xl font-bold cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto space-y-5 text-sm">
          {/* Connection Status Card */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <span
                className={`w-3 h-3 rounded-full animate-pulse ${
                  status?.isConnected
                    ? 'bg-emerald-500'
                    : status?.hasQr
                    ? 'bg-amber-500'
                    : 'bg-rose-500'
                }`}
              />
              <div>
                <p className="font-semibold text-xs text-slate-800">
                  Status:{' '}
                  {status?.isConnected
                    ? `Connected (${status?.connectedUser || 'Active'})`
                    : status?.hasQr
                    ? 'QR Ready (Needs Scan)'
                    : 'Disconnected'}
                </p>
                <p className="text-[11px] text-slate-500">
                  {status?.isConnected
                    ? 'Socket linked and ready to dispatch WhatsApp alerts.'
                    : 'Scan the QR code from the server console or below.'}
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                onClick={fetchStatus}
                disabled={loadingStatus}
                className="px-2.5 py-1 text-xs border border-gray-300 rounded bg-white hover:bg-gray-50 text-slate-700 font-medium cursor-pointer"
              >
                {loadingStatus ? '...' : 'Refresh'}
              </button>
              {!status?.isConnected && (
                <button
                  onClick={handleInit}
                  className="px-2.5 py-1 text-xs bg-emerald-600 hover:bg-emerald-700 text-white rounded font-medium cursor-pointer"
                >
                  Pair / Init
                </button>
              )}
            </div>
          </div>

          {/* QR Code Preview if waiting for pairing */}
          {status?.hasQr && !status?.isConnected && (
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg text-center space-y-2">
              <p className="font-bold text-xs text-amber-900">
                Scan with WhatsApp (Linked Devices):
              </p>
              <div className="flex justify-center">
                <img
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(
                    status.qr
                  )}`}
                  alt="WhatsApp QR Code"
                  className="w-44 h-44 rounded border border-amber-300 shadow-xs bg-white p-2"
                />
              </div>
              <p className="text-[11px] text-amber-800">
                Session credentials will be saved in PostgreSQL and survive redeployments.
              </p>
            </div>
          )}

          {/* Recipient Selection */}
          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
              Select Whitelisted Recipient:
            </label>
            <select
              value={selectedRecipient}
              onChange={(e) => setSelectedRecipient(e.target.value)}
              className="w-full text-xs font-medium border border-gray-300 rounded-lg p-2.5 bg-white focus:outline-emerald-600 cursor-pointer"
            >
              <option value="ALL">
                📢 Broadcast to All Whitelisted Students
              </option>
              {students.map((st) => (
                <option key={st.enrollment_no} value={st.enrollment_no}>
                  {st.university_prn || st.enrollment_no} — {st.name} ({st.mobile || 'No Mobile'})
                </option>
              ))}
              {students.length === 0 && (
                <>
                  <option value="F23112050">F23112050 — RAJE ADITYA YOGESH (9699616876)</option>
                  <option value="F23112035">F23112035 — PAL NIHAR NIKHIL (9404241539)</option>
                  <option value="F23112061">F23112061 — HOLE ANSHU NITIN (8446016602)</option>
                  <option value="F23112151">F23112151 — SOHAM ATUL SHELKE (9970024042)</option>
                  <option value="FACULTY_CYV">CYV — Ms. C. Y. Vakte (Faculty, 8830673864)</option>
                </>
              )}
            </select>
            <p className="text-[11px] text-slate-500 mt-1">
              🔒 Whitelist active: Messages are strictly restricted to verified test recipients and faculty CYV.
            </p>
          </div>

          {/* Notification Type Selector */}
          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
              Notification Template Type:
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setType('custom')}
                className={`py-2 px-3 text-xs font-semibold rounded-lg border transition-all cursor-pointer ${
                  type === 'custom'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                    : 'border-gray-200 bg-white hover:bg-gray-50 text-slate-600'
                }`}
              >
                Custom Notice
              </button>
              <button
                type="button"
                onClick={() => setType('defaulter')}
                className={`py-2 px-3 text-xs font-semibold rounded-lg border transition-all cursor-pointer ${
                  type === 'defaulter'
                    ? 'border-amber-600 bg-amber-50 text-amber-800'
                    : 'border-gray-200 bg-white hover:bg-gray-50 text-slate-600'
                }`}
              >
                Defaulter Alert (&lt;75%)
              </button>
              <button
                type="button"
                onClick={() => setType('result')}
                className={`py-2 px-3 text-xs font-semibold rounded-lg border transition-all cursor-pointer ${
                  type === 'result'
                    ? 'border-blue-600 bg-blue-50 text-blue-800'
                    : 'border-gray-200 bg-white hover:bg-gray-50 text-slate-600'
                }`}
              >
                Result Published
              </button>
            </div>
          </div>

          {/* Form Fields Based on Type */}
          {type === 'custom' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                    Notice Title:
                  </label>
                  <input
                    type="text"
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    className="w-full text-xs border border-gray-300 rounded p-2 bg-white"
                    placeholder="e.g. DEPARTMENT ALERT"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                    Signatory / Author:
                  </label>
                  <input
                    type="text"
                    value={customAuthor}
                    onChange={(e) => setCustomAuthor(e.target.value)}
                    className="w-full text-xs border border-gray-300 rounded p-2 bg-white"
                    placeholder="e.g. Dr.(Mrs.) N. F. Shaikh"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Message Content:
                </label>
                <textarea
                  rows={3}
                  value={customMsg}
                  onChange={(e) => setCustomMsg(e.target.value)}
                  className="w-full text-xs border border-gray-300 rounded-lg p-2.5 focus:outline-emerald-600"
                  placeholder="Type your message here..."
                />
              </div>

              {/* WhatsApp Live Preview Bubble */}
              <WhatsAppPreviewBubble
                title={customTitle}
                message={customMsg}
                author={customAuthor}
              />
            </div>
          )}

          {type === 'defaulter' && (
            <div className="space-y-3 bg-amber-50/50 p-3 rounded-lg border border-amber-200">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-amber-200/70">
                <span className="text-[11px] font-bold uppercase tracking-wider text-amber-900">
                  {selectedRecipient === 'ALL' ? '📢 Broadcasting General Notice to All' : 'Recipient Mode'}
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => { setDefaulterGeneral(true); setSelectedRecipient('ALL'); }}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded border cursor-pointer ${
                      selectedRecipient === 'ALL' || defaulterGeneral
                        ? 'bg-amber-700 text-white border-amber-700'
                        : 'bg-white text-slate-700 border-gray-300'
                    }`}
                  >
                    📢 General Msg to All
                  </button>
                  {selectedRecipient !== 'ALL' && (
                    <button
                      type="button"
                      onClick={() => setDefaulterGeneral(false)}
                      className={`px-2.5 py-1 text-[11px] font-semibold rounded border cursor-pointer ${
                        !defaulterGeneral
                          ? 'bg-rose-700 text-white border-rose-700'
                          : 'bg-white text-slate-700 border-gray-300'
                      }`}
                    >
                      👤 Personalized (%)
                    </button>
                  )}
                </div>
              </div>

              {selectedRecipient === 'ALL' || defaulterGeneral ? (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                      General Notice Title:
                    </label>
                    <input
                      type="text"
                      value={defaulterTitle}
                      onChange={(e) => setDefaulterTitle(e.target.value)}
                      className="w-full text-xs border border-gray-300 rounded p-2 bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                      General Defaulter Message to All:
                    </label>
                    <textarea
                      rows={3}
                      value={defaulterGeneralMsg}
                      onChange={(e) => setDefaulterGeneralMsg(e.target.value)}
                      className="w-full text-xs border border-gray-300 rounded-lg p-2.5 bg-white"
                    />
                  </div>
                  <WhatsAppPreviewBubble
                    title={defaulterTitle}
                    message={defaulterGeneralMsg}
                    author={customAuthor}
                  />
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                        Attendance Percentage (%):
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        value={defaulterPercent}
                        onChange={(e) => setDefaulterPercent(e.target.value)}
                        className="w-full text-xs border border-gray-300 rounded p-2 bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                        Defaulter Tier:
                      </label>
                      <div className="p-2 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded">
                        HIGH RISK (&lt; 75%)
                      </div>
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                      Subjects with Shortfall:
                    </label>
                    <input
                      type="text"
                      value={subjectShortfall}
                      onChange={(e) => setSubjectShortfall(e.target.value)}
                      className="w-full text-xs border border-gray-300 rounded p-2 bg-white"
                      placeholder="e.g. CNS (52%), DBMS (60%)"
                    />
                  </div>
                </>
              )}
            </div>
          )}

          {type === 'result' && (
            <div className="space-y-3 bg-blue-50/50 p-3 rounded-lg border border-blue-200">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-blue-200/70">
                <span className="text-[11px] font-bold uppercase tracking-wider text-blue-900">
                  {selectedRecipient === 'ALL' ? '📢 Broadcasting General Announcement to All' : 'Recipient Mode'}
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => { setResultGeneral(true); setSelectedRecipient('ALL'); }}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded border cursor-pointer ${
                      selectedRecipient === 'ALL' || resultGeneral
                        ? 'bg-blue-700 text-white border-blue-700'
                        : 'bg-white text-slate-700 border-gray-300'
                    }`}
                  >
                    📢 General Msg to All
                  </button>
                  {selectedRecipient !== 'ALL' && (
                    <button
                      type="button"
                      onClick={() => setResultGeneral(false)}
                      className={`px-2.5 py-1 text-[11px] font-semibold rounded border cursor-pointer ${
                        !resultGeneral
                          ? 'bg-indigo-700 text-white border-indigo-700'
                          : 'bg-white text-slate-700 border-gray-300'
                      }`}
                    >
                      👤 Personalized (SGPA)
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                    Semester:
                  </label>
                  <select
                    value={resultSem}
                    onChange={(e) => {
                      const sem = e.target.value;
                      setResultSem(sem);
                      setResultTitle(`SEMESTER ${sem} EXAM RESULTS PUBLISHED`);
                      setResultGeneralMsg(`Dear Students, Semester ${sem} examination results are now published! Log in to the Department Automation Portal to view your subject grades, SGPA, and download your statement of marks.`);
                    }}
                    className="w-full text-xs border border-gray-300 rounded p-2 bg-white"
                  >
                    <option value="3">Semester 3</option>
                    <option value="4">Semester 4</option>
                    <option value="5">Semester 5</option>
                    <option value="6">Semester 6</option>
                    <option value="7">Semester 7</option>
                    <option value="8">Semester 8</option>
                  </select>
                </div>

                {!(selectedRecipient === 'ALL' || resultGeneral) ? (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                      SGPA:
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={resultSgpa}
                      onChange={(e) => setResultSgpa(e.target.value)}
                      className="w-full text-xs border border-gray-300 rounded p-2 bg-white"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                      General Announcement Title:
                    </label>
                    <input
                      type="text"
                      value={resultTitle}
                      onChange={(e) => setResultTitle(e.target.value)}
                      className="w-full text-xs border border-gray-300 rounded p-2 bg-white"
                    />
                  </div>
                )}
              </div>

              {selectedRecipient === 'ALL' || resultGeneral ? (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                      General Result Message to All:
                    </label>
                    <textarea
                      rows={3}
                      value={resultGeneralMsg}
                      onChange={(e) => setResultGeneralMsg(e.target.value)}
                      className="w-full text-xs border border-gray-300 rounded-lg p-2.5 bg-white"
                    />
                  </div>
                  <WhatsAppPreviewBubble
                    title={resultTitle}
                    message={resultGeneralMsg}
                    author={customAuthor}
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                    Result Status:
                  </label>
                  <input
                    type="text"
                    value={resultStatus}
                    onChange={(e) => setResultStatus(e.target.value)}
                    className="w-full text-xs border border-gray-300 rounded p-2 bg-white"
                  />
                </div>
              )}
            </div>
          )}

          {/* Feedback Display */}
          {lastResult && (
            <div
              className={`p-3 rounded-lg text-xs border ${
                lastResult.success
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-rose-50 border-rose-300 text-rose-900'
              }`}
            >
              <p className="font-bold">
                {lastResult.success ? '✓ Notification Dispatched' : '✕ Delivery Error'}
              </p>
              <p className="mt-0.5">
                {lastResult.success
                  ? 'The WhatsApp notification was successfully accepted by the Baileys socket!'
                  : lastResult.error}
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="bg-gray-50 border-t border-gray-200 px-6 py-3.5 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 border border-gray-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-gray-100 transition-colors cursor-pointer"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handleSend}
            disabled={sending || !status?.isConnected}
            className={`px-5 py-2 rounded-lg text-xs font-bold text-white shadow-sm flex items-center gap-2 transition-all cursor-pointer ${
              status?.isConnected
                ? 'bg-emerald-600 hover:bg-emerald-700'
                : 'bg-gray-400 cursor-not-allowed opacity-75'
            }`}
          >
            {sending ? (
              <>
                <svg className="animate-spin h-4 w-4 text-white" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                </svg>
                <span>Dispatching WhatsApp...</span>
              </>
            ) : (
              <>
                <span>💬</span>
                <span>Send WhatsApp Notification</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
