from planner import pick_checker


def run_job(work, *args):
    return work(*args)


def check_tool(section):
    # The work is handed over as a function, imported from another file.
    return run_job(pick_checker, section)
