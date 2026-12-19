import React, { useEffect, useRef, useState } from 'react';

export default function App() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [jobUrl, setJobUrl] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [runStatus, setRunStatus] = useState({ state: 'idle', label: '' });
  const [profile, setProfile] = useState(null);
  const [screenshot, setScreenshot] = useState('');
  const [logs, setLogs] = useState([]);

  const logEndRef = useRef(null);
  const eventSourceRef = useRef(null);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  useEffect(() => {
    return () => {
      eventSourceRef.current?.close();
    };
  }, []);

  function appendLog(text, level = '') {
    setLogs((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        time: new Date().toLocaleTimeString(),
        text,
        level,
      },
    ]);
  }

  function handleFileSelect(file) {
    if (!file) return;
    setSelectedFile(file);
  }

  async function handleStart(e) {
    e.preventDefault();
    if (!selectedFile || isRunning) return;

    eventSourceRef.current?.close();
    setIsRunning(true);
    setLogs([]);
    setProfile(null);
    setScreenshot('');
    setRunStatus({ state: 'running', label: 'Running autonomous agent...' });
    appendLog(`Uploading ${selectedFile.name}...`);

    const formData = new FormData();
    formData.append('resume', selectedFile);
    if (jobUrl.trim()) {
      formData.append('jobUrls', jobUrl.trim());
    }

    try {
      const resp = await fetch('/api/apply', { method: 'POST', body: formData });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Upload failed');
      }

      appendLog(`Run started (ID: ${data.runId.slice(0, 8)})`);
      const es = new EventSource(data.streamUrl);
      eventSourceRef.current = es;

      es.onmessage = (event) => {
        const evt = JSON.parse(event.data);
        if (evt.screenshotBase64) {
          setScreenshot(`data:image/jpeg;base64,${evt.screenshotBase64}`);
        }

        if (evt.type === 'profile' && evt.profile) {
          setProfile(evt.profile);
          appendLog(evt.message, 'ok');
        } else if (evt.type === 'action') {
          appendLog(`Step ${evt.step}: ${evt.tool}(${JSON.stringify(evt.args)})`, 'action');
        } else if (evt.type === 'result') {
          appendLog(`  -> ${evt.ok ? 'OK' : 'ERR'}: ${evt.detail}`, evt.ok ? 'ok' : 'warn');
        } else if (evt.type === 'warning') {
          appendLog(evt.message, 'warn');
        } else if (evt.type === 'done') {
          appendLog(`SUBMITTED: ${evt.confirmationMessage}`, 'ok');
        } else if (evt.type === 'failed') {
          appendLog(`STOPPED: ${evt.reason}`, 'err');
        } else if (evt.type === 'completed') {
          setRunStatus({ state: 'ok', label: 'Run completed' });
          setIsRunning(false);
          appendLog(evt.message, 'ok');
          es.close();
        } else if (evt.type === 'error') {
          setRunStatus({ state: 'err', label: 'Error' });
          setIsRunning(false);
          appendLog(evt.message, 'err');
          es.close();
        } else if (evt.message) {
          appendLog(evt.message);
        }
      };

      es.onerror = () => {
        setIsRunning(false);
        es.close();
      };
    } catch (err) {
      setRunStatus({ state: 'err', label: 'Failed' });
      setIsRunning(false);
      appendLog(err.message, 'err');
    }
  }

  const profilePills = profile
    ? [
        profile.fullName,
        profile.email,
        profile.location?.city,
        ...(profile.targetRoles || []).slice(0, 2),
      ].filter(Boolean)
    : [];

  return (
    <div className="container">
      <header className="header">
        <h1>Jobify Agent</h1>
        <p className="subtitle">
          Drop your resume and an optional Workday job URL — the autonomous agent handles
          accounts, custom dropdowns, checkboxes, and submission.
        </p>
      </header>

      <form className="card" onSubmit={handleStart}>
        <label
          className={`dropzone ${isDragging ? 'dragover' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            handleFileSelect(e.dataTransfer.files?.[0]);
          }}
        >
          <input
            type="file"
            accept=".pdf,.docx,.txt,.md"
            onChange={(e) => handleFileSelect(e.target.files?.[0])}
          />
          <div className="dropzone-title">
            {selectedFile
              ? `Selected: ${selectedFile.name}`
              : 'Drop your resume here or click to upload'}
          </div>
          <div className="dropzone-hint">PDF, DOCX, or TXT</div>
        </label>

        <div className="field-group">
          <label className="field-label" htmlFor="jobUrlInput">
            Workday Job URL (optional — leave blank to auto-discover from resume)
          </label>
          <input
            id="jobUrlInput"
            type="url"
            className="url-input"
            value={jobUrl}
            onChange={(e) => setJobUrl(e.target.value)}
            placeholder="https://company.wd5.myworkdayjobs.com/en-US/Careers/job/..."
          />
        </div>

        <button type="submit" className="btn-primary" disabled={!selectedFile || isRunning}>
          {isRunning ? 'Agent Running...' : 'Start Autonomous Agent'}
        </button>
      </form>

      {runStatus.state !== 'idle' && (
        <section className="card">
          <div className={`status-badge ${runStatus.state}`}>{runStatus.label}</div>

          {profilePills.length > 0 && (
            <div className="pill-row">
              {profilePills.map((pill) => (
                <span key={pill} className="pill">
                  {pill}
                </span>
              ))}
            </div>
          )}

          <div className="preview-grid">
            <div className="viewport-wrapper">
              {screenshot ? (
                <img src={screenshot} alt="Live browser viewport" className="viewport-img" />
              ) : (
                <div className="viewport-placeholder">Waiting for browser screenshot...</div>
              )}
            </div>

            <div className="log-box">
              {logs.map((entry) => (
                <div key={entry.id} className={`log-entry ${entry.level}`}>
                  [{entry.time}] {entry.text}
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
