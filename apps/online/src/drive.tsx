import "./ui/base.css";
import { createRoot } from "react-dom/client";
import { DrivePage } from "./drive/DrivePage.js";
import { api, bindAccount } from "./client/api.js";
import { initializeTheme, Loading, PageError, PageBoundary } from "./ui/chrome.js";
initializeTheme();
const root = createRoot(document.getElementById("root")!);
root.render(<Loading label="正在读取账号" />);
void api
  .session()
  .then((session) => {
    bindAccount(session.user?.id);
    root.render(
      <PageBoundary>
        <DrivePage session={session} />
      </PageBoundary>,
    );
  })
  .catch(() =>
    root.render(
      <PageError
        title="无法连接到文档库"
        message="请检查网络连接后重试。"
        label="重试"
        action={() => location.reload()}
      />,
    ),
  );
