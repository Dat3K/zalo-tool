# Zalo Bulk Messaging

Công cụ gửi tin nhắn Zalo 1-1 tới danh sách liên hệ đã đồng ý nhận tin, với nội dung cá nhân hoá theo từng người nhận và biến thể câu chữ.

## Language

**Người nhận (Recipient)**:
Một liên hệ Zalo trong một **Đợt gửi**, được xác định bằng định danh Zalo (UID hoặc số điện thoại) kèm dữ liệu dùng cho **Cá nhân hoá**.
_Avoid_: Target, đối tượng, khách hàng

**Tài khoản gửi (Sender Account)**:
Tài khoản Zalo cá nhân dùng để gửi tin trong **Đợt gửi**.
_Avoid_: Bot, account

**Liên hệ đã đồng ý (Consented Contact)**:
Người đã kết bạn Zalo với **Tài khoản gửi** hoặc đã đồng ý nhận tin từ tài khoản này; đây là tập **Người nhận** hợp lệ duy nhất của một **Đợt gửi**.
_Avoid_: Lead, người lạ, cold list

**Đợt gửi (Batch)**:
Một lần chạy gửi một danh sách **Người nhận** theo cùng một **Mẫu tin**, có tiến độ được lưu lại để dừng và chạy tiếp.
_Avoid_: Chiến dịch, campaign, hàng loạt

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
