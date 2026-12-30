import { type RefObject, useEffect, useState } from "react";
import { Dimensions, Keyboard, Platform, type View } from "react-native";

/** 手机键盘弹出时，面板底部被遮住的高度；网页和桌面始终为 0。 */
export function useKeyboardInset(root: RefObject<View | null>): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const ios = Platform.OS === "ios";
    const show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", (event) => {
      const { height } = event.endCoordinates;
      // Android 的键盘高度已扣除系统栏；iOS 的包含底部安全区，要减去面板底边到屏幕底的距离。
      if (!ios) return setInset(height);
      root.current?.measureInWindow((_x, y, _width, viewHeight) => {
        const gap = Dimensions.get("window").height - (y + viewHeight);
        setInset(Math.max(0, height - Math.max(0, gap)));
      });
    });
    const hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () =>
      setInset(0),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, [root]);
  return inset;
}
