# Thử lại, tạm hoãn và dừng theo chuỗi khi Zalo giới hạn tần suất

Trước đây một tín hiệu **Giới hạn tần suất** dừng ngay cả **Đợt gửi** trong 15 phút và chặn **Tiếp tục** cho tới hết thời gian chờ. Nay mỗi lần **Giới hạn tần suất** ở bước gửi được thử lại 3 lần (cách nhau 5 giây); nếu vẫn bị giới hạn, **Người nhận** được **Tạm hoãn** xuống cuối hàng chờ và đợt tiếp tục với người khác. Mỗi **Người nhận** có tối đa một **Lượt gửi lại** tự động ở hàng chờ sau (vẫn thử lại 3 lần); hết lượt mà còn bị giới hạn thì coi là **Lỗi** (hoặc **Gửi một phần** không thử lại nếu text đã tới và lỗi ở bước gửi tệp). Đủ 3 **Người nhận** liên tiếp dùng hết các lần thử lại mà vẫn bị giới hạn (kể cả khi đã thành **Lỗi** ở **Lượt gửi lại**, và cùng một người chỉ chiếm một vị trí trong chuỗi) thì đợt chuyển sang **Tạm dừng do giới hạn tần suất** 15 phút; mọi kết quả không phải giới hạn tần suất hoặc thao tác dừng/tiếp tục thủ công đặt lại chuỗi. Nút **Tiếp tục** luôn bấm được khi đang tạm dừng do giới hạn để chạy lại ngay, bỏ qua thời gian chờ; không tự động chạy lại sau 15 phút. Quy tắc áp dụng chung cho mọi đường gửi (Đợt gửi, Đợt kết bạn, nút Kết bạn thủ công). Các con số cố định trong `src/defaults.ts` (3 lần thử lại, 3 người liên tiếp, 5 giây); 15 phút dùng chung `DEFAULT_COOLDOWN_MS` / `ZALOTOOL_COOLDOWN_MS` hiện có, không thêm cài đặt giao diện.

## Considered Options

- **Giữ việc dừng cả đợt ngay ở tín hiệu giới hạn đầu tiên**: bị loại — người dùng muốn thử lại và bỏ qua từng người bị giới hạn để tiếp tục với người khác.
- **Thử lại vô hạn hoặc quay vòng hàng chờ vô hạn**: bị loại — có thể lặp mãi với 1–2 người bị giới hạn; mỗi người chỉ có một **Lượt gửi lại** ở hàng chờ sau.
- **Đếm "dính" theo mọi tín hiệu giới hạn, kể cả khi thử lại thành công**: bị loại — chỉ người không gửi được sau khi hết lần thử lại mới đáng dừng đợt; thử lại thành công không tính và đặt lại chuỗi.
- **Không tính người thành Lỗi ở Lượt gửi lại vào chuỗi**: bị loại — người đó vẫn đang bị Zalo giới hạn; tính vào chuỗi để bảo vệ tài khoản.
- **Đếm trùng một người ở cả hai lượt thành hai vị trí trong chuỗi**: bị loại — chuỗi là "3 người liên tiếp", cùng một người chỉ chiếm một vị trí.
- **Thêm trạng thái riêng `deferred`**: bị loại — dùng lại trạng thái **Chờ thử lại** (`held`) kèm thứ tự hoãn trong DB là đủ, tránh nhân đôi trạng thái và báo cáo.
- **Thêm ô cài đặt UI cho số lần thử lại / ngưỡng**: bị loại — giữ cố định trong `src/defaults.ts`; thời gian chờ 15 phút tiếp tục theo `ZALOTOOL_COOLDOWN_MS` hiện có.
- **Tự động chạy lại sau 15 phút hoặc khóa nút Tiếp tục tới hết cooldown**: bị loại — người dùng muốn chủ động bấm **Tiếp tục** để thử lại và bỏ qua thời gian chờ.
- **Chỉ áp dụng cho đợt chạy tự động, không áp dụng gửi lời mời thủ công**: bị loại — dùng chung logic để nhất quán.

## Consequences

- **Người nhận** bị tạm hoãn vẫn hiển thị **Chờ thử lại**; hàng chờ xử lý pending (và người chờ thử lại không do giới hạn tần suất) trước, rồi mới tới hàng hoãn theo FIFO — cần lưu thời điểm/số lần hoãn trong DB và đổi cách chọn người kế tiếp.
- Lỗi giới hạn tần suất ở bước gửi tệp sau khi text đã tới vẫn giữ **Gửi một phần** và không bao giờ gửi lại text; hết **Lượt gửi lại** mà vẫn lỗi thì thành **Gửi một phần** không thử lại.
- API `POST /resume` không còn trả 409 vì cooldown; `cooldownUntil` chỉ còn là thông tin hiển thị. Nút **Kết bạn** thủ công cũng không bị khóa bởi cooldown.
- Chuỗi 3 người liên tiếp chỉ lưu trong bộ nhớ của lượt chạy hiện tại; khởi động lại ứng dụng hoặc tạm dừng/tiếp tục thủ công sẽ bắt đầu chuỗi mới.
- Các kiểm thử cũ khẳng định "rate-limit dừng đợt ngay" và "resume bị 409 trong cooldown" phải được cập nhật theo hành vi mới; README, ghi chú UI và cột lỗi của **Người nhận** phải mô tả đúng số lần thử lại và việc tạm hoãn.
