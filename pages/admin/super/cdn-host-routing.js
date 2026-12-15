import { useState, useEffect } from 'react';
import SuperLayout from '../../../components/SuperLayout';

const API_URL = '/api/dashboard/super/cdn-host-routing';

// أوضاع التحويل (لازم تطابق CDN_MODES في lib/media/cdnHostRouting.js)
const MODE_OPTIONS = [
  {
    value: 'all',
    icon: '🌐',
    title: 'كل التطبيق',
    desc: 'روابط الفيديو لكل الطلاب تُحوَّل إلى هوست الـ CDN الجديد.',
    confirm: 'سيتم تحويل روابط الفيديو لكل المستخدمين إلى هوست الـ CDN. هل أنت متأكد؟',
  },
  {
    value: 'whitelist',
    icon: '👥',
    title: 'مستخدمون محددون فقط',
    desc: 'التحويل يُطبَّق فقط على الطلاب المضافين في القائمة أدناه، والباقي يبقى على Bunny.',
    confirm: 'سيتم إيقاف التحويل لكل المستخدمين عدا المضافين في القائمة. هل أنت متأكد؟',
  },
];

export default function CdnHostRoutingManager() {
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState(null);
  const [cdnHost, setCdnHost] = useState('');
  const [items, setItems] = useState([]);
  const [toast, setToast] = useState({ show: false, msg: '', type: 'success' });
  const [confirmData, setConfirmData] = useState({ show: false, msg: '', action: null });

  const [formData, setFormData] = useState({ value: '', label: '', note: '' });

  const showToast = (msg, type = 'success') => {
    setToast({ show: true, msg, type });
    setTimeout(() => setToast({ show: false, msg, type }), 3000);
  };

  const showConfirm = (msg, action) => {
    setConfirmData({ show: true, msg, action });
  };

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await fetch(API_URL);
      if (res.ok) {
        const data = await res.json();
        setMode(data.mode);
        setCdnHost(data.cdnHost || '');
        setItems(data.items || []);
      } else {
        showToast('فشل جلب الإعدادات', 'error');
      }
    } catch (err) {
      showToast('خطأ في جلب البيانات', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const executeAction = async (action, payload = {}) => {
    setConfirmData({ show: false, msg: '', action: null });
    setLoading(true);
    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, payload }),
      });
      const data = await res.json();
      if (res.ok) {
        showToast(data.message, 'success');
        fetchData();
      } else {
        showToast(data.error || data.message, 'error');
      }
    } catch (e) {
      showToast('خطأ في الاتصال', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleSelectMode = (option) => {
    if (loading || option.value === mode) return;
    showConfirm(option.confirm, () => executeAction('set_mode', { mode: option.value }));
  };

  const handleAdd = (e) => {
    e.preventDefault();
    if (!formData.value.trim()) {
      showToast('يجب إدخال اسم المستخدم أو رقم الهاتف أو معرّف المستخدم', 'error');
      return;
    }
    executeAction('add', formData);
    setFormData({ value: '', label: '', note: '' });
  };

  const isAllMode = mode === 'all';

  return (
    <SuperLayout title="تحويل هوست الفيديو (CDN)">
      <div className="cdn-wrapper">
        <div className="page-header">
          <div>
            <h1>🌐 تحويل هوست الفيديو (CDN)</h1>
            <p>
              تحكّم في استبدال هوست روابط الفيديو القادمة من Bunny Stream بهوست الـ CDN
              الجديد. اختر تطبيق التحويل على <strong>كل التطبيق</strong>، أو على
              <strong> مستخدمين محددين فقط</strong> (مثلاً طالب اشتكى من بطء أو عدم تشغيل الفيديو).
              التغيير يسري خلال دقيقة تقريباً.
            </p>
            {cdnHost && (
              <p className="host-line">
                الهوست الحالي للـ CDN: <span className="mono" dir="ltr">{cdnHost}</span>
              </p>
            )}
          </div>
        </div>

        {/* ───────── وضع التحويل ───────── */}
        <div className="panel">
          <div className="panel-header">
            <h2>⚙️ وضع التحويل</h2>
          </div>
          <div className="panel-body">
            <div className="mode-grid">
              {MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`mode-card ${mode === option.value ? 'selected' : ''}`}
                  onClick={() => handleSelectMode(option)}
                  disabled={loading && mode === null}
                >
                  <span className="mode-icon">{option.icon}</span>
                  <span className="mode-text">
                    <strong>{option.title}</strong>
                    <small>{option.desc}</small>
                  </span>
                  {mode === option.value && <span className="mode-badge">الوضع الحالي</span>}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* ───────── القائمة البيضاء ───────── */}
        <div className="panel mt-panel">
          <div className="panel-header">
            <h2>➕ إضافة طالب للقائمة</h2>
          </div>
          <div className="panel-body">
            {isAllMode && (
              <div className="notice">
                ℹ️ الوضع الحالي «كل التطبيق»، فالقائمة غير مستخدمة الآن. يمكنك تجهيزها مسبقاً وستُطبَّق عند
                التحويل إلى وضع «مستخدمون محددون فقط».
              </div>
            )}
            <form onSubmit={handleAdd} className="add-form">
              <div className="form-group">
                <label>اسم المستخدم أو رقم الهاتف أو البريد الإلكتروني أو user_id (سيتم استخراج user_id تلقائياً) *</label>
                <input
                  className="input"
                  type="text"
                  placeholder="مثال: username123 أو 01012345678 أو example@mail.com أو 42"
                  value={formData.value}
                  onChange={(e) => setFormData({ ...formData, value: e.target.value })}
                />
              </div>
              <div className="grid-2">
                <div className="form-group">
                  <label>اسم الطالب (للتوضيح فقط)</label>
                  <input
                    className="input"
                    type="text"
                    placeholder="مثال: أحمد محمد"
                    value={formData.label}
                    onChange={(e) => setFormData({ ...formData, label: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label>ملاحظة</label>
                  <input
                    className="input"
                    type="text"
                    placeholder="مثال: الفيديو لا يعمل مع الشبكة عنده"
                    value={formData.note}
                    onChange={(e) => setFormData({ ...formData, note: e.target.value })}
                  />
                </div>
              </div>
              <button type="submit" className="btn primary" disabled={loading}>
                إضافة إلى القائمة
              </button>
            </form>
          </div>
        </div>

        <div className="panel mt-panel">
          <div className="panel-header">
            <h2>📋 الطلاب في القائمة ({items.length})</h2>
          </div>
          <div className="table-responsive">
            <table>
              <thead>
                <tr>
                  <th>المعرّف</th>
                  <th>الاسم</th>
                  <th>ملاحظة</th>
                  <th>الحالة</th>
                  <th>تاريخ الإضافة</th>
                  <th>إجراءات</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 && !loading && (
                  <tr>
                    <td colSpan={6} className="empty-msg">
                      لا يوجد طلاب في القائمة حتى الآن
                    </td>
                  </tr>
                )}
                {items.map((item) => (
                  <tr key={item.id}>
                    <td className="mono">{item.value}</td>
                    <td>{item.label || '-'}</td>
                    <td className="sub-txt">{item.note || '-'}</td>
                    <td>
                      <span className={`status-tag ${item.is_active ? 'active' : 'inactive'}`}>
                        {item.is_active ? 'مفعّل' : 'معطّل'}
                      </span>
                    </td>
                    <td className="sub-txt">{new Date(item.created_at).toLocaleString('ar-EG')}</td>
                    <td className="actions-cell">
                      <button
                        className="icon-btn"
                        title={item.is_active ? 'تعطيل' : 'تفعيل'}
                        onClick={() =>
                          showConfirm(
                            item.is_active ? 'هل تريد تعطيل هذا العنصر؟' : 'هل تريد تفعيل هذا العنصر؟',
                            () => executeAction('toggle', { id: item.id, is_active: !item.is_active })
                          )
                        }
                      >
                        {item.is_active ? '⏸️' : '▶️'}
                      </button>
                      <button
                        className="icon-btn delete"
                        title="حذف"
                        onClick={() =>
                          showConfirm('هل أنت متأكد من حذف هذا العنصر نهائياً؟', () =>
                            executeAction('delete', { id: item.id })
                          )
                        }
                      >
                        🗑️
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {confirmData.show && (
          <div className="modal-overlay blur-bg">
            <div className="modal-box confirm-box">
              <h3>⚠️ تأكيد الإجراء</h3>
              <p>{confirmData.msg}</p>
              <div className="modal-footer centered">
                <button className="btn cancel" onClick={() => setConfirmData({ show: false })}>
                  تراجع
                </button>
                <button className="btn success-btn" onClick={confirmData.action}>
                  نعم، تأكيد
                </button>
              </div>
            </div>
          </div>
        )}

        {toast.show && <div className={`toast show ${toast.type}`}>{toast.msg}</div>}

        <style jsx>{`
          .cdn-wrapper {
            padding-bottom: 50px;
            color: var(--text-primary);
          }
          .page-header {
            margin-bottom: 25px;
            border-bottom: 1px solid var(--border);
            padding-bottom: 20px;
          }
          .page-header h1 {
            margin: 0 0 8px 0;
            color: var(--text-primary);
            font-size: 1.8rem;
            font-weight: 800;
          }
          .page-header p {
            margin: 0;
            color: var(--text-secondary);
            line-height: 1.7;
            max-width: 800px;
          }
          .page-header .host-line {
            margin-top: 10px;
            font-size: 0.9rem;
          }

          .panel {
            background: var(--bg-surface);
            border-radius: 16px;
            border: 1px solid var(--border);
            overflow: hidden;
            box-shadow: var(--shadow);
          }
          .mt-panel {
            margin-top: 25px;
          }
          .panel-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 20px;
            border-bottom: 1px solid var(--border);
            background: var(--bg-elevated);
          }
          .panel-header h2 {
            margin: 0;
            font-size: 1.15rem;
            color: var(--text-primary);
            font-weight: bold;
          }
          .panel-body {
            padding: 20px;
          }

          /* ── وضع التحويل ── */
          .mode-grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 15px;
          }
          .mode-card {
            position: relative;
            display: flex;
            align-items: flex-start;
            gap: 14px;
            padding: 18px;
            text-align: right;
            background: var(--bg-base);
            border: 2px solid var(--border);
            border-radius: 14px;
            color: var(--text-primary);
            font-family: inherit;
            cursor: pointer;
            transition: 0.2s;
          }
          .mode-card:hover {
            border-color: var(--border-accent);
            transform: translateY(-2px);
          }
          .mode-card.selected {
            border-color: var(--gold);
            background: var(--gold-dimmer);
            box-shadow: 0 0 0 2px var(--gold-dimmer);
          }
          .mode-icon {
            font-size: 1.8rem;
            line-height: 1;
          }
          .mode-text {
            display: flex;
            flex-direction: column;
            gap: 6px;
          }
          .mode-text strong {
            font-size: 1.05rem;
          }
          .mode-text small {
            color: var(--text-secondary);
            line-height: 1.6;
            font-size: 0.85rem;
          }
          .mode-badge {
            position: absolute;
            top: 10px;
            left: 10px;
            padding: 3px 10px;
            border-radius: 20px;
            background: var(--gold);
            color: #111009;
            font-size: 0.72rem;
            font-weight: bold;
          }

          .notice {
            margin-bottom: 15px;
            padding: 12px 15px;
            border-radius: 10px;
            background: var(--gold-dimmer);
            border: 1px solid var(--border-accent);
            color: var(--text-secondary);
            font-size: 0.9rem;
            line-height: 1.7;
          }

          /* ── النموذج ── */
          .add-form {
            display: flex;
            flex-direction: column;
            gap: 15px;
          }
          .form-group label {
            display: block;
            color: var(--text-secondary);
            margin-bottom: 8px;
            font-size: 0.9rem;
            font-weight: bold;
          }
          .input {
            width: 100%;
            padding: 12px 15px;
            background: var(--bg-base);
            border: 1px solid var(--border);
            border-radius: 8px;
            color: var(--text-primary);
            font-family: inherit;
            font-size: 1rem;
            transition: 0.2s;
          }
          .input:focus {
            border-color: var(--gold);
            outline: none;
            box-shadow: 0 0 0 2px var(--gold-dimmer);
          }
          .grid-2 {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 15px;
          }

          .btn {
            padding: 10px 20px;
            border-radius: 8px;
            border: none;
            font-weight: bold;
            cursor: pointer;
            transition: 0.2s;
            font-size: 0.95rem;
            align-self: flex-start;
          }
          .btn.primary {
            background: var(--gold);
            color: #111009;
          }
          .btn.primary:hover {
            background: var(--gold-light);
            transform: translateY(-2px);
          }
          .success-btn {
            background: #22c55e;
            color: white;
            padding: 10px 20px;
            border-radius: 8px;
            border: none;
            font-weight: bold;
            cursor: pointer;
          }
          .btn.cancel {
            background: transparent;
            border: 1px solid var(--border);
            color: var(--text-secondary);
          }

          /* ── الجدول ── */
          .table-responsive {
            overflow-x: auto;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            text-align: right;
          }
          th {
            padding: 15px 20px;
            color: var(--text-muted);
            font-size: 0.85rem;
            text-transform: uppercase;
            background: var(--bg-elevated);
            border-bottom: 1px solid var(--border);
            font-weight: bold;
          }
          td {
            padding: 15px 20px;
            border-bottom: 1px solid var(--border);
            color: var(--text-secondary);
            vertical-align: middle;
          }
          tr:last-child td {
            border-bottom: none;
          }
          tr:hover td {
            background: var(--bg-hover);
          }
          .mono {
            font-family: monospace;
            color: var(--text-primary);
            font-weight: bold;
          }
          .sub-txt {
            font-size: 0.85em;
            color: var(--text-muted);
          }
          .empty-msg {
            text-align: center;
            color: var(--text-muted);
            padding: 30px;
            font-style: italic;
          }

          .status-tag {
            padding: 4px 12px;
            border-radius: 20px;
            font-size: 0.85rem;
            font-weight: bold;
            border: 1px solid var(--border);
          }
          .status-tag.active {
            color: #4ade80;
            background: rgba(74, 222, 128, 0.1);
            border-color: rgba(74, 222, 128, 0.3);
          }
          .status-tag.inactive {
            color: #f87171;
            background: rgba(248, 113, 113, 0.1);
            border-color: rgba(248, 113, 113, 0.3);
          }

          .actions-cell {
            display: flex;
            gap: 8px;
          }
          .icon-btn {
            background: var(--bg-elevated);
            color: var(--text-primary);
            border: 1px solid var(--border);
            width: 35px;
            height: 35px;
            border-radius: 8px;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: 0.2s;
          }
          .icon-btn:hover {
            filter: brightness(1.2);
            transform: scale(1.05);
          }
          .icon-btn.delete {
            color: #ef4444;
          }
          .icon-btn.delete:hover {
            background: rgba(239, 68, 68, 0.1);
            border-color: #ef4444;
          }

          /* ── النوافذ والإشعارات ── */
          .blur-bg {
            backdrop-filter: blur(5px);
          }
          .modal-overlay {
            position: fixed;
            inset: 0;
            background: rgba(0, 0, 0, 0.8);
            z-index: 1200;
            display: flex;
            justify-content: center;
            align-items: center;
          }
          .modal-box {
            background: var(--bg-surface);
            width: 95%;
            max-width: 400px;
            border-radius: 16px;
            border: 1px solid var(--border-accent);
            padding: 25px;
            text-align: center;
          }
          .modal-box h3 {
            color: var(--gold);
            margin-top: 0;
          }
          .modal-footer.centered {
            display: flex;
            justify-content: center;
            gap: 10px;
            padding-top: 10px;
          }

          .toast {
            position: fixed;
            bottom: 30px;
            left: 50%;
            transform: translateX(-50%);
            background: var(--bg-elevated);
            color: var(--text-primary);
            padding: 12px 25px;
            border-radius: 50px;
            font-weight: bold;
            box-shadow: var(--shadow);
            z-index: 20000;
            border: 1px solid var(--border);
          }
          .toast.success {
            border-bottom: 3px solid #22c55e;
          }
          .toast.error {
            border-bottom: 3px solid #ef4444;
          }

          @media (max-width: 600px) {
            .grid-2,
            .mode-grid {
              grid-template-columns: 1fr;
            }
          }
        `}</style>
      </div>
    </SuperLayout>
  );
}
