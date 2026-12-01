document.addEventListener('DOMContentLoaded', () => {
  const dropzone = document.getElementById('upload-dropzone');
  const fileInput = document.getElementById('file-input');
  const browseTrigger = document.getElementById('browse-trigger');
  const fileList = document.getElementById('file-list');
  const editorTabs = document.getElementById('editor-tabs');
  const codeContent = document.getElementById('code-content');
  const lineNumbers = document.getElementById('line-numbers');
  const btnRun = document.getElementById('btn-run-review');
  const btnSpinner = document.getElementById('review-spinner');
  const systemStatus = document.getElementById('system-status');
  const riskScoreValue = document.getElementById('risk-score-value');
  const issuesList = document.getElementById('issues-list');

  let filesStore = [];
  let activeFileIndex = -1;

  browseTrigger.addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', (e) => {
    handleFiles(Array.from(e.target.files));
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });

  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files.length) {
      handleFiles(Array.from(e.dataTransfer.files));
    }
  });

  function handleFiles(files) {
    files.forEach(file => {
      const reader = new FileReader();
      reader.onload = (e) => {
        filesStore.push({
          name: file.name,
          size: file.size,
          content: e.target.result
        });
        updateFileList();
        selectFile(filesStore.length - 1);
      };
      reader.readAsText(file);
    });
  }

  function updateFileList() {
    fileList.innerHTML = '';
    editorTabs.innerHTML = '';

    filesStore.forEach((file, index) => {
      const fileItem = document.createElement('div');
      fileItem.className = 'file-item';
      fileItem.innerHTML = `
        <div class="file-info">
          <span>📄</span>
          <span>${file.name}</span>
        </div>
        <button class="remove-file-btn" data-index="${index}">✕</button>
      `;
      fileList.appendChild(fileItem);

      const tab = document.createElement('div');
      tab.className = `editor-tab ${index === activeFileIndex ? 'active' : ''}`;
      tab.innerText = file.name;
      tab.addEventListener('click', () => selectFile(index));
      editorTabs.appendChild(tab);
    });

    document.querySelectorAll('.remove-file-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(e.target.getAttribute('data-index'));
        filesStore.splice(idx, 1);
        activeFileIndex = filesStore.length - 1;
        updateFileList();
        if (activeFileIndex >= 0) {
          selectFile(activeFileIndex);
        } else {
          codeContent.textContent = '// Select or upload a file to view code contents...';
          lineNumbers.textContent = '1';
        }
      });
    });
  }

  function selectFile(index) {
    if (index < 0 || index >= filesStore.length) return;
    activeFileIndex = index;
    const file = filesStore[index];
    codeContent.textContent = file.content;
    
    const lines = file.content.split('\n').length;
    lineNumbers.innerHTML = Array.from({ length: lines }, (_, i) => i + 1).join('<br>');
    
    updateFileList();
  }

  btnRun.addEventListener('click', async () => {
    if (filesStore.length === 0) {
      alert('Please upload code files first.');
      return;
    }

    systemStatus.className = 'status-badge status-reviewing';
    systemStatus.innerHTML = '<span class="status-dot"></span> Analyzing...';
    btnSpinner.style.display = 'inline-block';
    btnRun.disabled = true;

    try {
      const data = await reviewAllFiles(filesStore);
      renderResults(data);
    } catch (err) {
      alert(`Review failed: ${err.message}`);
    } finally {
      systemStatus.className = 'status-badge status-ready';
      systemStatus.innerHTML = '<span class="status-dot"></span> System Ready';
      btnSpinner.style.display = 'none';
      btnRun.disabled = false;
    }
  });

  // Actually sends each uploaded file's real content to the backend
  // (/api/syntax-check then /api/review) and aggregates the results,
  // instead of the previous hardcoded/fake response.
  async function reviewAllFiles(files) {
    const perFileResults = [];

    for (const file of files) {
      let syntaxResult = null;
      try {
        const syntaxRes = await fetch('/api/syntax-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: file.content, filename: file.name })
        });
        syntaxResult = await syntaxRes.json();
      } catch {
        syntaxResult = null; // non-fatal; review can proceed without it
      }

      const reviewRes = await fetch('/api/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: file.content, filename: file.name, syntaxResult })
      });

      if (!reviewRes.ok) {
        const errBody = await reviewRes.json().catch(() => ({}));
        throw new Error(errBody.error || `Server returned ${reviewRes.status} for ${file.name}`);
      }

      const result = await reviewRes.json();
      perFileResults.push({ filename: file.name, ...result });
    }

    // Aggregate across all uploaded files into the shape renderResults expects.
    const issues = perFileResults.flatMap(r =>
      (r.issues || []).map(issue => ({
        severity: issue.severity,
        line: issue.line,
        title: `${issue.title}${perFileResults.length > 1 ? ` (${r.filename})` : ''}`,
        explanation: issue.detail,
        fix: issue.suggestion
      }))
    );

    const riskScore = perFileResults.length
      ? Math.max(...perFileResults.map(r => Number(r.riskScore) || 0))
      : 0;

    const summary = perFileResults.map(r => r.summary).filter(Boolean).join(' ');

    return {
      riskScore,
      totalIssues: issues.length,
      critical: issues.filter(i => i.severity === 'critical').length,
      warning: issues.filter(i => i.severity === 'warning').length,
      info: issues.filter(i => i.severity === 'info').length,
      summary: summary || 'Review complete.',
      issues
    };
  }

  function renderResults(data) {
    animateCounter(riskScoreValue, 0, data.riskScore, 600);
    document.getElementById('summary-text').innerText = data.summary;
    document.getElementById('metric-total').innerText = data.totalIssues;
    document.getElementById('metric-critical').innerText = data.critical;
    document.getElementById('metric-warning').innerText = data.warning;
    document.getElementById('metric-info').innerText = data.info;

    issuesList.innerHTML = '';
    data.issues.forEach(issue => {
      const card = document.createElement('div');
      card.className = `issue-card severity-${issue.severity}`;
      card.innerHTML = `
        <div class="issue-meta">
          <span class="severity-badge ${issue.severity}">${issue.severity}</span>
          <span class="issue-location">Line ${issue.line}</span>
        </div>
        <div class="issue-title">${issue.title}</div>
        <div class="issue-explanation">${issue.explanation}</div>
        <div class="issue-fix">Suggested Fix: <code>${issue.fix}</code></div>
      `;
      issuesList.appendChild(card);
    });
  }

  function animateCounter(element, start, end, duration) {
    let current = start;
    const range = end - start;
    const increment = end > start ? 1 : -1;
    const stepTime = Math.abs(Math.floor(duration / range));
    const timer = setInterval(() => {
      current += increment;
      element.innerText = current;
      if (current === end) {
        clearInterval(timer);
      }
    }, stepTime || 10);
  }
});