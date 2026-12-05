# VMOS Trial — JavaScript / Tampermonkey

File chính: **`vmos-trial.user.js`**, chạy trực tiếp bằng Tampermonkey trên web
VMOS. Có khung nhỏ theo dõi đăng ký, mail tạm và OTP tự động. CAPTCHA đăng ký và
CAPTCHA nhận máy được giải thủ công. Bản web không cần Python, Node hay Termux
để chạy.

## Mới trong v1.4.3 — sửa request phiên và xử lý code 2017

- Đồng bộ header `registrationClientType` và `channel` cho request đăng nhập.
- Khi VMOS trả code `2017`, tool báo rõ cần đăng nhập lại trên trang VMOS chính
  thức thay vì hiện thông báo chung. Sau khi đăng nhập lại cùng tài khoản trong
  tab, bấm **Tiếp tục** để đồng bộ phiên mới.
- Gửi OTP đặt mật khẩu và cập nhật mật khẩu bằng endpoint `updateUserPasswordV2`
  kèm token/userId của phiên vừa đăng nhập.

## Mới trong v1.4.2 — sửa lỗi phiên khi đặt mật khẩu VMOS

- Đồng bộ bộ header phiên với frontend VMOS hiện tại (`appVersion 3.12.051517`,
  `requestsource` và `SupplierType`).
- Luồng đặt mật khẩu ngay sau đăng nhập dùng lại endpoint
  `updateUserPasswordV2`, đúng với hộp thoại đổi mật khẩu khi đăng nhập của VMOS.

## v1.4.1 — đã được thay thế ở v1.4.2

- Gọi endpoint `updateUserPassword` (bỏ hậu tố `V2`) và không gửi header `Token`
  khi đặt mật khẩu, đúng với API hiện tại của VMOS.
- Mật khẩu gửi lên được băm bằng MD5 thay vì SHA-256.
- Không đổi luồng đăng ký, đọc OTP hay nhận trial; chỉ sửa bước tạo mật khẩu sau
  khi xác minh OTP.

## Mới trong v1.4.0 — tự tạo mật khẩu VMOS

- Sau khi đăng ký OTP, tool tự tạo mật khẩu VMOS ngẫu nhiên, yêu cầu mã xác minh
  mới qua email và đặt mật khẩu cho tài khoản. Nếu bước này lỗi, tài khoản vẫn
  được lưu; bấm **Tạo mật khẩu VMOS** hoặc **Tiếp tục** để thử lại.
- Mật khẩu VMOS được che trong **Thông tin tài khoản**; dùng **Hiện MK VMOS**
  để xem. **Copy thông tin TK** và file xuất tài khoản có cả mật khẩu VMOS.
- Tài khoản VMOS cũ chưa có mật khẩu có thể dùng nút **Tạo mật khẩu VMOS** để
  đặt bằng OTP email.

## Mới trong v1.3.0 — sửa kẹt sau CAPTCHA

- Bổ sung nút kích hoạt DOM mà SDK Aliyun yêu cầu ngay cả khi mở bằng `show()`.
  Bật gửi kết quả ngay khi tương tác xác minh hoàn tất, vẫn để bạn tự giải.
- Các hàm gọi lại của Aliyun và Promise chạy trong ngữ cảnh JavaScript của
  trang VMOS; tool nhận kết quả qua sự kiện chứa chuỗi JSON. Cách này tránh
  truyền trực tiếp hàm/đối tượng từ môi trường Tampermonkey sang SDK. Mật khẩu
  mail và token VMOS không đi qua phần kết nối CAPTCHA.
- Nhật ký hiển thị riêng từng bước: **Đã kết nối cửa sổ CAPTCHA** → **CAPTCHA
  đã sẵn sàng** → **Đã nhận dữ liệu CAPTCHA. Đang yêu cầu VMOS gửi OTP…** →
  **VMOS đã chấp nhận gửi OTP** → **Đợi mail VMOS…**.
- Nếu SDK lỗi hoặc không khởi tạo được, tool báo lỗi thay vì chờ âm thầm;
  nếu chưa nhận kết quả sau một phút, tool báo cách mở lại/dừng để tiếp tục.
  VMOS trả mã chờ `1013` thì tool kiểm tra OTP đã gửi gần đây, không báo nhầm
  thành đăng ký thất bại. Chỉ mã từ email VMOS và hộp thư đang dùng mới được đọc.

Sau cập nhật, tải lại trang VMOS, kiểm tra tiêu đề **v1.4.3**, bấm **Tiếp tục**
với hộp thư đang lưu. Nếu Tampermonkey hỏi quyền mới `GM_addElement`, cấp quyền
để nối cửa sổ CAPTCHA với tool. Không cần reset để tạo mail khác chỉ vì lỗi này.
Lưu ý: thấy hình CAPTCHA hoàn tất chưa có nghĩa VMOS đã chấp nhận gửi email;
hãy theo dõi bước và mã lỗi trong nhật ký.

## Mới trong v1.2.0

- Sửa lỗi bảng bị che khi CAPTCHA xuất hiện: tool không còn hạ lớp hiển thị
  xuống dưới lớp phủ. Trong lúc giải CAPTCHA, bảng chuyển thành thanh nhỏ ở
  góc trên, có **Mở lại CAPTCHA** và **Dừng**; bảng đầy đủ trở lại khi kết thúc.
  Trình duyệt có hỗ trợ Popover dùng lớp hiển thị trên cùng. Nếu trang thay
  nội dung làm gỡ khung tool, khung được gắn lại mà không chạy đăng ký lần nữa.
- **Tự vào tài khoản ngay sau khi đăng ký thành công**: lưu phiên VMOS đã nhận
  từ server rồi tải trang tài khoản. Bạn không cần bấm **Mở tài khoản** lần đầu.
  Nếu bật nhận trial, tool tiếp tục bước này sau khi tải lại trong chính tab
  đang đăng ký. Dấu tiếp tục chỉ dùng một lần, hết hạn sau 5 phút và phải khớp
  tài khoản; không tự lặp đăng ký hay gửi lại yêu cầu nhận máy chưa rõ kết quả.

## Mới trong v1.1.0

- **Reset / TK mới** lưu thông tin tài khoản hiện tại vào lịch sử trên trình
  duyệt, xóa tiến trình hiện tại và đưa nút chính về **Bắt đầu**. Bạn bấm
  **Bắt đầu** khi muốn tạo một hộp thư và đăng ký tài khoản mới; không tự lặp
  đăng ký. Reset không xóa tài khoản trên VMOS và không thay đổi điều kiện trial.
- Sau khi VMOS xác nhận đăng ký, mục **Thông tin tài khoản** hiện email đăng
  nhập, UID và thông tin mật khẩu. Mật khẩu VMOS được tool tự tạo sau khi xác minh
  OTP; mật khẩu hộp thư **Mail.tm** có nhãn riêng,
  mặc định được che; dùng **Hiện MK mail** để xem. **Copy thông tin TK** sao chép
  email, UID và hai mật khẩu; nội dung copy này không chứa token phiên.
- Chọn tài khoản cũ trong danh sách **Đã lưu** để xem thông tin sau khi reset.
  Dùng **Xuất TK này** để giữ riêng tài khoản đang xem, **Xuất tất cả** để
  xuất cả lịch sử. **Xóa hết** xóa dữ liệu và lịch sử trên trình duyệt này.
  Lịch sử không được gửi lên GitHub hoặc máy chủ khác.

## Dùng trực tiếp trên web bằng Tampermonkey

1. Cài [Tampermonkey](https://www.tampermonkey.net/) trong trình duyệt có hỗ trợ
   tiện ích này. Trên điện thoại cần trình duyệt hỗ trợ userscript/Tampermonkey;
   không phải mọi trình duyệt Android đều cài được extension.
2. Mở [link cài/cập nhật userscript](https://raw.githubusercontent.com/QuocHoa789/cl/main/vmos-trial.user.js)
   và chọn cài trong Tampermonkey nếu trình duyệt nhận diện. Hoặc mở file
   [vmos-trial.user.js](./vmos-trial.user.js), copy toàn bộ nội dung,
   tạo userscript mới trong Tampermonkey rồi dán và lưu. Metadata của script chỉ
   cho phép chạy trên `cloud.vmoscloud.com` và `www.vmoscloud.com`; Tampermonkey
   có thể hỏi quyền kết nối Mail.tm/VMOS. Chỉ chấp nhận hai máy chủ API này.
   Nếu Chrome không chạy userscript, kiểm tra tùy chọn **Allow User Scripts**
   trong phần quản lý tiện ích hoặc **Developer mode**, theo phiên bản trình
   duyệt và hướng dẫn Tampermonkey.
3. Mở <https://cloud.vmoscloud.com/>. Khung **VMOS Trial** nhỏ ở góc phải dưới
   là giao diện của tool. Tick điều khoản, bấm **Bắt đầu**, rồi giải CAPTCHA
   Aliyun khi khung yêu cầu. Tool tự tạo Mail.tm, gửi OTP, đọc email và đăng ký.
4. Khi VMOS xác nhận đăng ký thành công, tab tự chuyển vào tài khoản vừa tạo.
   Nếu bật nhận trial và đủ điều kiện, tool tiếp tục mở CAPTCHA nhận máy sau
   khi tải lại. Giải CAPTCHA đó để tool gửi yêu cầu nhận máy. Nút **Mở tài khoản**
   vẫn có thể dùng khi cần mở lại tài khoản đã lưu.

Khung giữ tiến trình trong `GM_setValue`, nên tải lại trang vẫn theo dõi được:
email, bước hiện tại, nhật ký, phiên VMOS và trạng thái nhận máy. Có **Dừng**,
**Tiếp tục**, **Gửi lại OTP**, **Nhận trial**, **Reset / TK mới**, **Xuất tất cả**
và **Xóa hết**. Chỉ một tab
được chạy cùng lúc trên VMOS Cloud. Trang chủ `www.vmoscloud.com` chỉ hiện bảng
để mở VMOS Cloud; đăng ký chạy trên `cloud.vmoscloud.com`. Tool dùng Web Locks
để tránh chạy hai tab; nếu trình duyệt thiếu Web Locks, tool báo lỗi.
Nếu mạng lỗi sau khi gửi OTP đăng nhập hoặc yêu cầu nhận máy, tool sẽ không tự
gửi lại để tránh tạo yêu cầu trùng; hãy kiểm tra tài khoản trước.
Các nút **Xuất TK này** / **Xuất tất cả** tạo file có mật khẩu hộp thư và token
VMOS, cần giữ riêng. **Reset / TK mới** lưu thông tin cũ trước khi làm mới;
nếu lưu thất bại thì giữ nguyên tài khoản hiện tại.

Nếu đóng CAPTCHA, dùng **Mở lại CAPTCHA** trên thanh nhỏ hoặc **Mở CAPTCHA**
trong khung để mở lại. Nút **−** trên
thanh tiêu đề thu gọn bảng; **+** mở lại. Bản này chạy một tiến trình tài khoản
mỗi lần. Dữ liệu vẫn còn sau khi đóng hoặc tải lại trang, nhưng việc đọc OTP
chỉ chạy khi tab đang mở và tiến trình hoạt động; bấm **Tiếp tục** để chạy lại.

Userscript không tự giải CAPTCHA và không đọc mật khẩu Google/email cá nhân.
VMOS có thể từ chối mail tạm hoặc không cấp trial. Khi bị từ chối, tool dừng và
báo trong nhật ký; dùng giao diện chính thức của VMOS nếu cần email cá nhân.
Đoạn script không cần truy cập tài khoản Google của bạn.

Khung dùng Shadow DOM để tách kiểu chữ/màu với trang VMOS; dữ liệu API chỉ được
đưa lên giao diện bằng `textContent`. Mật khẩu mail/token không xuất hiện trong
nhật ký. **Mở tài khoản** là thao tác chủ động chuyển tài khoản đang mở trong
tab, có hộp xác nhận khi bấm nút; lần đăng ký mới tự chuyển ngay theo tính năng
tự vào tài khoản. **Xóa hết** chỉ xóa dữ liệu của tool, không xóa tài khoản trên
VMOS hay hộp thư ở Mail.tm. Đừng xóa dữ liệu trước khi xuất nếu cần giữ lại.

## Bản Python cũ trên Termux

Các file Python được giữ để dùng độc lập khi cần. Chúng không phải thành phần
phụ thuộc của userscript.

```sh
cd ~/vmos-trial
python vmos_trial.py auto --copy
```

Nếu Termux chưa có Python: `pkg install python`. `--copy` dùng
`termux-clipboard-set` nếu có Termux:API; nếu chưa có, tool vẫn chạy và lưu file
để bạn sao chép thủ công. Không cần cài Termux:API để sử dụng tool.

1. Chấp nhận điều khoản khi tool hỏi. Tool tạo một hộp thư qua
   [Mail.tm](https://mail.tm/) và in địa chỉ email.
2. Trang VMOS được mở. Nhập địa chỉ email đó trên website, tiếp tục và giải
   CAPTCHA gửi mã. **Không nhập OTP trên website**: tool đang đợi email trên
   Termux và sẽ tự gửi OTP để hoàn tất đăng ký. Thời gian mặc định là 180 giây;
   dùng `--otp-timeout 300` nếu cần thêm thời gian.
3. Sau khi lưu phiên, tool kiểm tra tài khoản có ưu đãi nhận máy và máy còn trống.
   Nếu có, tool tạo file `trial-bookmarklet-....txt`. File được chép vào clipboard
   khi `--copy` dùng được; nếu không, chạy lệnh `cat 'đường-dẫn-file'` mà tool in
   rồi sao chép toàn bộ dòng bắt đầu bằng `javascript:`.
4. Trên Chrome Android, lưu một dấu trang bất kỳ, đặt tên **VMOS trial**, chọn
   sửa dấu trang và thay URL bằng toàn bộ dòng vừa sao chép. Mở
   <https://cloud.vmoscloud.com/>, gõ **VMOS trial** trên thanh địa chỉ và chọn
   kết quả dấu trang đó. Chỉ gõ tên trong ô tìm kiếm của trang sẽ không chạy.
5. Khung hỗ trợ xuất hiện trong trang VMOS. Bấm **Giải CAPTCHA nhận máy** và tự
   giải CAPTCHA. Đoạn hỗ trợ tự chọn vùng còn máy và gửi yêu cầu nhận miễn phí.
   Khi VMOS xác nhận thành công, bấm **Mở tài khoản** để xem máy của tài khoản vừa
   tạo. Thao tác này chuyển tài khoản đang mở trong Chrome sang tài khoản đó.

Nếu trình duyệt chặn bookmarklet hoặc trang thay đổi, đăng nhập và nhận trial
bằng giao diện VMOS. Chrome có thể xóa tiền tố `javascript:` khi dán trực tiếp
vào thanh địa chỉ; dùng dấu trang như các bước trên. Chưa kiểm tra trực tiếp các
bước trình duyệt trên điện thoại này.

Các lệnh khác:

```sh
# Email cá nhân, nhập OTP thủ công
python vmos_trial.py register --email ban@example.com

# Mail tạm + OTP tự động, bỏ bước trial
python vmos_trial.py auto --no-trial

# Tạo lại đoạn hỗ trợ trial từ phiên đã lưu
python vmos_trial.py trial --session sessions/session-TEN-FILE.json --copy

# Đọc mã từ hộp thư đã lưu, ví dụ sau khi gửi lại OTP trên website
python vmos_trial.py otp --mailbox sessions/mailbox-TEN-FILE.json

# Kiểm tra trạng thái trial chung, chỉ đọc
python vmos_trial.py status
```

Mail.tm có thể bị VMOS từ chối; tool không đổi tên miền để né chặn. VMOS quyết
định quyền nhận trial, thời lượng và tình trạng máy. `status` chỉ là trạng thái
chung. Bước nhận máy chỉ dùng ưu đãi miễn phí đang cấp cho tài khoản; không tạo
đơn trả phí. Nếu yêu cầu nhận máy bị lỗi mạng, kiểm tra trên website trước khi
thử lại vì server có thể đã nhận yêu cầu.

Trong `sessions/`, tool lưu thông tin mở lại hộp thư (địa chỉ/mật khẩu), phiên
VMOS (token) và bookmarklet chứa token. Mỗi file có tên mới và quyền `600`.
Giữ riêng các file và nội dung clipboard này. Nên lưu trong thư mục riêng của
Termux; bộ nhớ chia sẻ Android có thể không áp dụng quyền Unix như `600`.
Mail.tm là mail tạm, không đảm bảo giữ hộp thư lâu dài; đừng dựa vào đó để giữ
một tài khoản quan trọng.

Luồng email/OTP và API được đối chiếu với frontend công khai VMOS phiên bản
`3.12.042030` ngày 04/12/2026 và
[hướng dẫn chính thức](https://www.vmoscloud.com/help/ways-to-sign-up-vmoscloud-account.html).
API frontend có thể thay đổi. Đã kiểm tra trực tiếp lệnh `status` và danh sách
tên miền Mail.tm. Các luồng đăng ký, đọc OTP và nhận máy có kiểm tra mô phỏng;
chưa hoàn tất đăng ký/nhận máy thật vì cần người dùng giải CAPTCHA.

## Kiểm tra

Các kiểm tra Node mô phỏng API và CAPTCHA, cùng giao diện bằng jsdom; không tạo
tài khoản hay nhận máy thật. Đã kiểm tra tiến trình, khôi phục sau tải lại, dừng
giữa CAPTCHA, chống gửi trùng, lọc OTP, reset lưu lịch sử, hiện/copy thông tin
tài khoản, tự mở tài khoản, tiếp tục trial đúng tab, khôi phục khung khi trang
thay nội dung, truyền CAPTCHA giữa hai môi trường JavaScript khác nhau, mã chờ
`1013`, lỗi khởi tạo/dọn dẹp SDK và việc không ghi token vào nhật ký/giao diện.
Chưa kiểm thử trực tiếp userscript trong Tampermonkey với CAPTCHA thật.

```sh
npm ci
npm test
```

Kiểm tra bản Python cũ:

```sh
python -m unittest discover -s tests -v
node --test tests/test_trial_browser.cjs
```

Tài liệu API dùng để đối chiếu:

- [Tampermonkey GM_xmlhttpRequest](https://www.tampermonkey.net/documentation.php?locale=en&q=GM_xmlhttpRequest)
- [Tài liệu Mail.tm](https://docs.mail.tm/)
- [Aliyun: tích hợp CAPTCHA V2](https://www.alibabacloud.com/help/en/captcha/captcha2-0/user-guide/client-access)
- [Aliyun FAQ: cần nút kích hoạt kể cả khi dùng show()](https://www.alibabacloud.com/help/en/captcha/captcha2-0/user-guide/captcha-2-0-client-access-faq)
- [Tampermonkey: ngữ cảnh thực thi](https://www.tampermonkey.net/documentation.php?locale=en&q=sandbox)
