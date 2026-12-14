# Site access for Pocket Sand — Browser utilities

The extension's manifest requests access to all URLs because the tools can be used on sites chosen by the user. Chrome controls where the content scripts actually run.

To narrow access: open `chrome://extensions`, choose **Pocket Sand → Details → Site access**, and select **On specific sites**. Add only the sites where you want to use AutoClicker or Piercer. With **On click**, the extension is not running at page load, so a clicker configured to restart on page load cannot restart by itself.

The permission describes what an extension *can* read or change on an allowed page. In this build, AutoClicker reads chosen controls and saved targets; Piercer inspects visible layers while enabled. The extension has no analytics and sends nothing to us. The only thing it requests from the internet itself is an image you choose to save. See [PRIVACY.md](../PRIVACY.md) for what is stored locally.

For managed Chrome deployments, administrators can restrict extension hosts by policy. Validate the policy on the target managed browser before relying on it; this note does not claim a particular policy configuration has been tested with Pocket Sand.
