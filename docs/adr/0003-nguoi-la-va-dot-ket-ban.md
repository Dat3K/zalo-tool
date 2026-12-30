# Cho phép gửi tới Người lạ và chuyển người chặn tin sang Đợt kết bạn

Công cụ trước đây chỉ gửi tin cho bạn bè của Tài khoản gửi (ADR 0001). Nay một **Đợt gửi** gửi cho mọi **Người nhận** trong file — cả **Liên hệ đã đồng ý** lẫn **Người lạ** — trong cùng một lượt chạy. Người lạ không khớp danh sách bạn bè được xác định bằng `zalo_uid` có sẵn, hoặc tra `findUser(sdt)` lúc import nếu chỉ có `sdt`. Khi gửi nội dung đầu tiên của tin (text, hoặc ảnh kèm caption) mà Zalo trả lỗi "Không thể nhận tin nhắn từ bạn", **Người nhận** đó được đánh dấu **Cần kết bạn**. Khi Đợt gửi gốc hoàn tất, những người này được chuyển sang một **Đợt kết bạn** nháp riêng của đợt gốc; tại đó người dùng gửi **Lời mời kết bạn** kèm **Lời chào kết bạn** (Cá nhân hoá + Biến thể, tối đa 150 ký tự sau khi render, không Tệp đính kèm) theo cùng cơ chế delay/dừng/chạy tiếp, bằng nút "Gửi tất cả" hoặc nút "Kết bạn" từng dòng (khoá khi đợt đang chạy hoặc đang cooldown).

## Considered Options

- **Giữ ràng buộc chỉ gửi cho bạn bè**: bị loại — không gửi được tới người chưa kết bạn.
- **Tách Người lạ thành một Đợt gửi riêng ngay từ đầu**: bị loại — người dùng muốn một lượt gửi cho tất cả.
- **Đánh dấu Cần kết bạn cho mọi lỗi gửi hoặc cả mã 123**: bị loại — chỉ lỗi "Không thể nhận tin nhắn từ bạn" mới là dấu hiệu người nhận chặn tin người lạ; lỗi này còn mơ hồ (có thể do Tài khoản gửi bị gắn cờ spam) nên không tự động gửi lời mời kết bạn. Lỗi sau khi text đã tới (bước gửi tệp) không tính vì người nhận đã nhận được tin.
- **Gom người Cần kết bạn từ nhiều đợt gốc vào một Đợt kết bạn dùng chung**: bị loại — mỗi Đợt gửi gốc có Đợt kết bạn riêng để truy vết nguồn.
- **Tạo Đợt kết bạn ngay khi gặp người Cần kết bạn đầu tiên**: bị loại — sẽ chiếm chỗ đợt đang chạy trên UI và cho phép gửi song song hai đợt trên cùng tài khoản; chỉ tạo khi đợt gốc hoàn tất.
- **Gọi `getFriendRequestStatus` trước từng người**: bị loại — dùng danh sách bạn bè đã đồng bộ và mã trả về của `sendFriendRequest` (225 đã là bạn bè, 222 họ đã gửi lời mời trước, 215 có thể bị chặn).
- **Theo dõi chấp nhận kết bạn**: bị loại — chỉ ghi "Đã gửi lời mời" hoặc lỗi.
- **Tự động gửi lại Mẫu tin gốc sau khi được chấp nhận kết bạn**: bị loại — người dùng chủ động tạo Đợt gửi mới.

## Consequences

- Dòng dữ liệu chỉ có `sdt` và không khớp bạn bè phải gọi `findUser(sdt)` lúc import; việc này tốn quota tra cứu SĐT của Zalo (~40 lượt/tháng theo báo cáo cộng đồng) và thất bại nếu người đó tắt tìm kiếm bằng SĐT → `invalid`. Lỗi rate-limit/mất kết nối khi tra cứu (khác mã 216 không tìm thấy) dừng import và báo lỗi.
- Mã 123, 114 và các lỗi gửi khác vẫn là `failed`, không chuyển sang Đợt kết bạn.
- Dòng Cần kết bạn vẫn xuất hiện trong báo cáo Đợt gửi gốc (có liên kết sang Đợt kết bạn sau khi đợt gốc hoàn tất), không tính vào số sẽ gửi và không gửi lại khi chạy tiếp; Đợt gửi gốc hoàn tất khi hết người gửi được.
- Lời chào kết bạn vượt 150 ký tự sau khi render làm Người nhận đó `invalid`, không gửi; Lời chào kết bạn để trống ban đầu và bắt buộc nhập trước khi gửi.
- Đợt kết bạn dùng cài đặt delay/nghỉ mặc định như đợt mới, sửa được trước khi chạy; dòng đã gửi thành công không gửi lại, dòng lỗi gửi lại được như cơ chế chạy tiếp hiện có.
- Sau khi được chấp nhận kết bạn, người đó trở thành **Liên hệ đã đồng ý** nhưng không tự động nhận Mẫu tin gốc.
