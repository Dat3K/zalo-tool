import type { HistoryItem } from '../../../shared/types';
import { formatDateTime } from '../format';
import { Notice } from './bits';

interface Props {
  history: HistoryItem[];
  loadingId: string | null;
  onSelect: (id: string) => void;
}

export function HistoryView({ history, loadingId, onSelect }: Props) {
  return (
    <section className="card step-card">
      <div className="step-heading">
        <div>
          <h2>Lịch sử Đợt gửi &amp; Đợt kết bạn</h2>
          <p className="muted">Các đợt đã hoàn tất. Bấm "Xem báo cáo" để xem trạng thái từng Người nhận.</p>
        </div>
      </div>

      {history.length === 0 ? (
        <Notice kind="info">Chưa có đợt nào hoàn tất.</Notice>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Thời gian hoàn tất</th>
                <th>Loại</th>
                <th>Tổng Người nhận</th>
                <th>Đã gửi</th>
                <th>Gửi một phần</th>
                <th>Lỗi</th>
                <th>Cần kết bạn</th>
                <th>Đã là bạn bè</th>
                <th>Bỏ qua (lỗi/trùng)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {history.map((item) => {
                const skipped = item.counts.invalid + item.counts.duplicate;
                return (
                  <tr key={item.id}>
                    <td>{formatDateTime(item.finishedAt ?? item.createdAt)}</td>
                    <td>{item.kind === 'friend_request' ? 'Kết bạn' : 'Gửi tin'}</td>
                    <td className="num">{item.totalRecipients}</td>
                    <td className="num">{item.counts.sent}</td>
                    <td className="num">{item.counts.partial}</td>
                    <td className="num">{item.counts.failed}</td>
                    <td className="num">{item.counts.needs_friend}</td>
                    <td className="num">{item.counts.already_friend}</td>
                    <td className="num">{skipped}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-secondary btn-small"
                        disabled={loadingId === item.id}
                        onClick={() => onSelect(item.id)}
                      >
                        {loadingId === item.id ? 'Đang tải...' : 'Xem báo cáo'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
