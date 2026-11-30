/** Minimal public toolbar callback; native page state/navigation are unchanged. */
export const browserPluginAnchor='\t\t\t\t\t\t\tsandboxed !== void 0 && (0, react_jsx_runtime.jsx)("button", {';
export const browserPluginButton=`\t\t\t\t\t\t\tprops.manageExtensions && (0, react_jsx_runtime.jsx)("button", {
                                type: "button", className: Browser_module_css_default.tool,
                                "aria-label": "浏览器插件", title: "浏览器插件", onClick: props.manageExtensions,
                                children: "⊞"
                            }),
`;
export function extendBrowserPluginToolbar(code){if(code.includes(browserPluginButton))return code;if(code.split(browserPluginAnchor).length!==2)throw Error('BROWSER_PLUGIN_TOOLBAR_UPSTREAM_CHANGED');return code.replace(browserPluginAnchor,browserPluginButton+browserPluginAnchor);}
export function stripBrowserPluginToolbar(code){return code.replace(browserPluginButton,'');}
