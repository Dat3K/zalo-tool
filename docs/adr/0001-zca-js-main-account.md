# Dùng zca-js với tài khoản Zalo chính để gửi tin hàng loạt

Công cụ cần gửi 1-1 nội dung cá nhân hoá kèm ảnh/tệp tới danh sách liên hệ đã đồng ý, việc mà Zalo OA/ZBS chính thức không đáp ứng được (chỉ broadcast tới người quan tâm OA, mẫu ZBS phải duyệt và có phí). Quyết định dùng thư viện không chính thức `zca-js` (mô phỏng Zalo Web) với tài khoản Zalo chính của người dùng, chấp nhận rủi ro khoá/ban tài khoản và rủi ro thư viện hỏng khi Zalo Web thay đổi.

## Considered Options

- **Zalo OA / ZBS template chính thức**: bị loại — broadcast chỉ tới người đang quan tâm OA, giới hạn 1 tin truyền thông/người/ngày, mẫu phải được Zalo duyệt và có phí; không gửi được ảnh/tệp tuỳ ý với nội dung riêng từng người.
- **Tự động hoá UI Zalo PC/Web**: bị loại — dễ vỡ và chậm hơn `zca-js`, vẫn là tự động hoá không chính thức cùng rủi ro.
- **Tài khoản Zalo phụ**: bị loại — Người nhận chỉ kết bạn với tài khoản chính.

## Consequences

- Người nhận không còn bắt buộc là bạn bè của Tài khoản gửi; Người lạ bị chặn tin nhắn từ người lạ được chuyển sang Đợt kết bạn (xem ADR 0003).
- Rủi ro khoá/ban tài khoản Zalo chính được người dùng chấp nhận.
- Một ảnh đơn jpg/jpeg/png/webp kèm text được gửi thành 1 tin (text làm caption); các trường hợp còn lại (từ 2 tệp, gif/video/tệp thường, có quote) gửi text thành tin riêng trước rồi mới gửi tệp, nên có thể xảy ra trạng thái gửi một phần nếu upload tệp lỗi.
- Zalo không công bố giới hạn tần suất cho tài khoản cá nhân; công cụ phải tự giãn cách, kiểm tra giới hạn `sharefile` trước khi gửi và tự dừng khi gặp tín hiệu rate-limit/spam.
