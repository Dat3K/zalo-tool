# Zalo Bulk Messaging

Công cụ gửi tin nhắn Zalo 1-1 tới danh sách liên hệ (bạn bè và người lạ), với nội dung cá nhân hoá theo từng người nhận và biến thể câu chữ.

## Language

**Người nhận (Recipient)**:
Một **Liên hệ đã đồng ý** hoặc **Người lạ** trong một **Đợt gửi** hoặc **Đợt kết bạn**, được xác định bằng định danh Zalo (UID hoặc số điện thoại) kèm dữ liệu dùng cho **Cá nhân hoá**.
_Avoid_: Target, đối tượng, khách hàng

**Tài khoản gửi (Sender Account)**:
Tài khoản Zalo cá nhân dùng để gửi tin trong **Đợt gửi**.
_Avoid_: Bot, account

**Liên hệ đã đồng ý (Consented Contact)**:
Người đã kết bạn Zalo với **Tài khoản gửi**.
_Avoid_: Lead, khách hàng, cold list

**Người lạ (Stranger)**:
Người chưa kết bạn Zalo với **Tài khoản gửi**.
_Avoid_: Lead, khách hàng, cold list

**Đợt gửi (Batch)**:
Một lần chạy gửi một danh sách **Người nhận** theo cùng một **Mẫu tin**, có tiến độ được lưu lại để dừng và chạy tiếp.
_Avoid_: Chiến dịch, campaign, hàng loạt

**Cần kết bạn (Needs Friend)**:
Trạng thái của **Người nhận** khi Zalo từ chối gửi nội dung đầu tiên của tin với lỗi "Không thể nhận tin nhắn từ bạn"; người này được chuyển sang **Đợt kết bạn**.
_Avoid_: Người chặn tin, failed

**Đợt kết bạn (Friend-Request Batch)**:
Một đợt gửi **Lời mời kết bạn** tới những **Người nhận** ở trạng thái **Cần kết bạn**, có tiến độ lưu lại để dừng và chạy tiếp.
_Avoid_: Chiến dịch kết bạn

**Lời mời kết bạn (Friend Request)**:
Yêu cầu kết bạn Zalo gửi tới một **Người lạ**, kèm **Lời chào kết bạn**, không có **Tệp đính kèm**.
_Avoid_: Friend invite

**Lời chào kết bạn (Friend-Request Greeting)**:
Nội dung ngắn gửi kèm **Lời mời kết bạn**, có **Cá nhân hoá** và **Biến thể**.
_Avoid_: Tin nhắn kết bạn

**Mẫu tin (Message Template)**:
Nội dung của một tin sẽ gửi, gồm text, link và **Tệp đính kèm**, có **Cá nhân hoá** theo **Người nhận** và **Biến thể** tùy chọn.
_Avoid_: Kịch bản, nội dung mẫu, template

**Cá nhân hoá (Personalization)**:
Việc điền dữ liệu riêng của từng **Người nhận** vào **Mẫu tin** qua placeholder.
_Avoid_: Merge field, tuỳ biến nội dung

**Biến thể (Variation)**:
Các cách diễn đạt thay thế của cùng một đoạn trong **Mẫu tin**, được chọn ngẫu nhiên cho từng **Người nhận** để các tin không giống hệt nhau.
_Avoid_: Spintax, randomize

**Tệp đính kèm (Attachment)**:
Ảnh hoặc tệp gửi kèm **Mẫu tin**, dùng chung cho cả **Đợt gửi**.
_Avoid_: File, media

**Gửi một phần (Partial Send)**:
Trạng thái của một **Người nhận** khi text của **Mẫu tin** đã được gửi nhưng **Tệp đính kèm** chưa gửi xong; chạy tiếp chỉ gửi phần còn thiếu, không gửi lại text.
_Avoid_: Gửi lỗi, failed (khi text đã tới)

### Xử lý giới hạn tần suất

**Giới hạn tần suất (Rate Limit)**:
Tình trạng Zalo tạm thời không cho gửi hoặc không xác nhận đã gửi tin do tần suất gửi quá cao.
_Avoid_: Bị chặn (khi không rõ là giới hạn tần suất), spam

**Tạm hoãn (Deferred)**:
Trạng thái của một **Người nhận** khi vẫn bị **Giới hạn tần suất** sau các lần thử lại; người này được xếp xuống cuối hàng chờ để thử lại sau thay vì chặn cả **Đợt gửi**.
_Avoid_: Bỏ qua (dễ nhầm với Không hợp lệ/Trùng)

**Lượt gửi lại (Retry Pass)**:
Lần thử lại một **Người nhận** đã bị **Tạm hoãn** ở cuối hàng chờ; mỗi **Người nhận** chỉ có tối đa một **Lượt gửi lại** trong mỗi **Đợt gửi**, sau đó vẫn bị **Giới hạn tần suất** thì coi là **Lỗi** (hoặc **Gửi một phần** không thử lại nếu text đã tới).
_Avoid_: Vòng lặp thử lại

**Tạm dừng do giới hạn tần suất (Rate-Limit Pause)**:
Trạng thái của **Đợt gửi** khi 3 **Người nhận** liên tiếp dùng hết các lần thử lại mà vẫn bị **Giới hạn tần suất** (mỗi người chỉ chiếm một vị trí trong chuỗi). Đợt dừng 15 phút nhưng người dùng có thể bấm **Tiếp tục** để chạy ngay, bỏ qua thời gian chờ.
_Avoid_: Khóa tài khoản
