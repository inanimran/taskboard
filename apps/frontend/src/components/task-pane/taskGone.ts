import { createContext, useContext } from "react";

/** Whether the open task was deleted meanwhile. Its texts stay editable; nothing else can change it. */
export const TaskGoneContext = createContext(false);
export const useTaskGone = () => useContext(TaskGoneContext);
